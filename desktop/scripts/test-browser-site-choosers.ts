import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mock } from 'bun:test'
import type { ChoiceRequest } from '../src/main/browser-site-choosers'

mock.module('electron', () => ({ desktopCapturer: { getSources: () => { throw new Error('No OS enumeration in this test') } } }))
const { installSiteChoosers, canRequestDevice } = await import('../src/main/browser-site-choosers')
const origin = 'https://example.test'
const frame = { frameToken: 'first', origin, url: origin + '/index' } as Electron.WebFrameMain
let display!: (request: Electron.DisplayMediaRequestHandlerHandlerRequest, callback: (streams: Electron.Streams) => void) => void
let allowed!: (details: Electron.DevicePermissionHandlerHandlerDetails) => boolean
const session = Object.assign(new EventEmitter(), {
    setDisplayMediaRequestHandler(handler: typeof display) { display = handler },
    setDevicePermissionHandler(handler: typeof allowed) { allowed = handler }
}) as unknown as Electron.Session
const page = { session, mainFrame: frame, isDestroyed: () => false } as Electron.WebContents
const details = { isMainFrame: false, securityOrigin: origin }
assert.ok(canRequestDevice(session, origin, details, [page], null))
assert.ok(!canRequestDevice(session, origin, details, [], null))
assert.ok(!canRequestDevice(session, origin, details, [page], {} as Electron.WebContents))
assert.ok(!canRequestDevice(session, origin, { ...details, embeddingOrigin: 'https://other.test' }, [page], null))
assert.ok(!canRequestDevice(session, origin, { ...details, securityOrigin: 'https://other.test' }, [page], null))
const offered: ChoiceRequest[] = []
let listed = 0, active = true, fail = false
const dispose = installSiteChoosers(session, {
    eligible: (candidate, from) => active && candidate === frame && from === origin,
    choose: (_, offer) => { offered.push(offer); return true },
    permitted: (kind, from, id) => kind === 'usb' && from === origin && id === 'chosen'
}, async () => {
    if (fail) throw Error('Synthetic source lookup failed')
    listed++
    return [{ id: 'screen:1:0', label: 'Whole screen' }, { id: 'window:2:0', label: 'Second window' }]
})
const ask = (patch: Partial<Electron.DisplayMediaRequestHandlerHandlerRequest> = {}) => new Promise<Electron.Streams>(done => {
    display({ frame, videoRequested: true, userGesture: true, securityOrigin: origin, audioRequested: true, ...patch }, done)
})
for (const patch of [{frame:null}, {userGesture:false}, {videoRequested:false}, {securityOrigin:'https://other.test'}]) assert.deepEqual(await ask(patch), {})
assert.equal(listed, 0)
const stale = ask(); active = false; assert.deepEqual(await stale, {}); active = true
fail = true; assert.deepEqual(await ask(), {}); fail = false
assert.equal(offered.length, 0)
const chosen = ask(); await Promise.resolve(); offered.pop()!.select('window:2:0')
assert.deepEqual(await chosen, { video: { id: 'window:2:0', name: 'Second window' } }, 'only the chosen video, never audio')
const forged = ask(); await Promise.resolve(); offered.pop()!.select('window:3:0'); assert.deepEqual(await forged, {})
const usb = { deviceType: 'usb', origin, device: { deviceId: 'chosen' } } as Electron.DevicePermissionHandlerHandlerDetails
assert.equal(allowed(usb), true); assert.equal(allowed({...usb, origin:'https://other.test'}), false)
dispose(); assert.equal(allowed(usb), false); assert.deepEqual(await ask(), {})
assert.equal(session.listenerCount('select-usb-device'), 0)
console.log('Site chooser preflight, scoped device IDs, source lookup, video-only dispatch, cancellation, disposal: ok')
