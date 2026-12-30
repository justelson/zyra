import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentControlBroker } from '../src/main/agent-control/agent-control-broker'
import { FakeControlDriver } from '../src/main/agent-control/drivers/fake-driver'
import { redactControlElement, redactControlUrl } from '../src/main/agent-control/redaction'
import { assertBrowserAvailable, handBackSensitiveBrowser, pauseSensitiveBrowser, sensitiveBrowserState } from '../src/main/browser-sensitive-handoff'
import { createBrowserRecordingCaptureBroker } from '../src/main/browser-recording-capture'
mock.module('electron', () => ({ nativeImage: {} }))
const { captureBrowserPage, captureBrowserTabPreview } = await import('../src/main/browser-page-capture')
const { ZyraBrowserDriver } = await import('../src/main/agent-control/drivers/zyra-browser-driver')
const marker = 'synthetic-private'
let url = `https://fixture.invalid/?code=${marker}`
let sensitive = false
let commands = 0
const guest: any = { id: 42, getURL: () => url, mainFrame: {}, isDestroyed: () => false,
    getTitle: () => 'fixture', isLoadingMainFrame: () => false,
    executeJavaScriptInIsolatedWorld: async () => sensitive,
    debugger: { sendCommand: async () => { commands++; return { nodes: [] } } } }
const driver = new FakeControlDriver()
const broker = new AgentControlBroker({ drivers: [driver] })
const targetId = broker.targets.createTargetId('zyra-browser')
const target = broker.registerTarget({ target: { kind: 'zyra-browser', targetId, tabId: 'browser:test', ownerThreadId: 'thread:test', guestIdentity: 'guest:test', origin: new URL(url).origin }, driver, trustedIdentity: guest })
const principal = { type: 'root' as const, threadId: 'thread:test', turnId: 'turn:test' }
const request = () => broker.requestGrant({ principal, targetId, capabilities: ['observe.structure', 'pointer.click'], maxActions: 10 })
const approve = (pending = request()) => broker.approvePendingGrant({ pendingRequestId: pending.requestId, targetId, capabilities: pending.capabilities, durationMs: 60_000, maxActions: 10 })
const grant = approve()
const first = await broker.observe(principal, grant.grantId, targetId)
const pending = request()
const recording = createBrowserRecordingCaptureBroker()
const owner: any = { id: 1, mainFrame: {}, session: { setDisplayMediaRequestHandler() {} }, isDestroyed: () => false }
recording.arm(owner, guest, 'off')
const report = () => broker.updateWorkspaceState({
    threadId: principal.threadId, inspector: { open: true, activeWorkspace: 'browser' },
    browser: { open: true, tabs: [{ tabId: 'browser:test', targetId, url, title: marker }] }
})
report()
const state = pauseSensitiveBrowser(guest)
assert.ok(!JSON.stringify(broker.state().workspace).includes(marker), 'pause must erase previously published details')
assert.ok(!JSON.stringify(report()).includes(marker), 'delayed renderer reports cannot republish private values')
for (const key of ['login_hint', 'session_state', 'code_verifier', 'SAMLResponse', 'id_token', 'redirect_uri']) {
    assert.ok(!redactControlUrl(`https://fixture.invalid/login?${key}=${marker}#${marker}`)?.includes(marker), key)
}
assert.equal(state.origin, 'https://fixture.invalid')
assert.throws(request)
assert.throws(() => approve(pending))
assert.equal(recording.hasGrant(owner), false)
assert.equal(recording.hasRecording(owner), false)
assert.throws(() => recording.arm(owner, guest, 'tab'))
await assert.rejects(captureBrowserPage(guest), /paused/)
await assert.rejects(captureBrowserTabPreview(guest), /paused/)
const browser: any = new ZyraBrowserDriver('unused')
browser.ensureAttached = async () => {}
const registered = { target, trustedIdentity: guest }
for (const type of ['click','type','key','select','drag','navigate']) await assert.rejects(browser.act(registered, { type }, {}), /paused/)
await assert.rejects(browser.observe(registered, { mode: 'visual', includeScreenshot: true }), /paused/)
assert.equal(commands, 0)
assert.equal(assertBrowserAvailable({ ...guest }), 0)
url = 'https://other.invalid/'
assert.equal(handBackSensitiveBrowser(guest, state.epoch), false)
url = 'https://fixture.invalid/'
assert.equal(handBackSensitiveBrowser(guest, state.epoch), true)
assert.equal(handBackSensitiveBrowser(guest, state.epoch), false)
await assert.rejects(broker.observe(principal, grant.grantId, targetId))
const fresh = approve()
await assert.rejects(broker.act(principal, { version: 1, requestId: 'request:stale', grantId: fresh.grantId, targetId, observationRevision: first.revision, action: { type: 'click', elementRef: 'fixture:button' } }), /Observe it again/)
assert.ok((await broker.observe(principal, fresh.grantId, targetId)).revision > first.revision)
const artifacts = await mkdtemp(join(tmpdir(), 'zyra-privacy-images-'))
try {
    const pictures: any = new ZyraBrowserDriver(artifacts)
    pictures.ensureAttached = async () => {}
    pictures.captureRenderedPage = async () => ({ resize: () => ({ toJPEG: () => Buffer.from('sample') }) })
    const observed = await pictures.observe(registered, { revision:2, includeScreenshot:true })
    assert.ok(pictures.readScreenshot(observed.screenshotRef))
    const paused = pauseSensitiveBrowser(guest)
    assert.equal(pictures.readScreenshot(observed.screenshotRef), undefined, 'manual takeover retires screenshot references')
    assert.deepEqual(await readdir(artifacts), [], 'manual takeover removes cached agent screenshots')
    assert.ok(handBackSensitiveBrowser(guest,paused.epoch))
    assert.equal(pictures.readScreenshot(observed.screenshotRef), undefined)
} finally { await rm(artifacts,{recursive:true,force:true}) }
await browser.observe(registered, { revision: 3 })
sensitive = true
await assert.rejects(browser.act(registered, { type: 'key' }, {}), /paused/)
assert.ok(sensitiveBrowserState(guest).paused)
assert.ok(!JSON.stringify(redactControlElement({ role: 'textbox', name: `OTP ${marker}`, description: marker, value: marker } as any)).includes(marker))
assert.ok(!redactControlUrl(`https://fixture.invalid/?code=${marker}`)?.includes(marker))
assert.ok(handBackSensitiveBrowser(guest, sensitiveBrowserState(guest).epoch))
sensitive = false
guest.debugger.sendCommand = async () => ({ nodes: [{ role: { value: 'textbox' }, name: { value: `OTP ${marker}` } }] })
await assert.rejects(browser.observe(registered, { mode: 'visual', includeScreenshot: true }), /paused/)
assert.ok(handBackSensitiveBrowser(guest, sensitiveBrowserState(guest).epoch))
guest.executeJavaScriptInIsolatedWorld = async () => { throw new Error(marker) }
await assert.rejects(captureBrowserPage(guest), (error: Error) => !error.message.includes(marker))
// Run the actual isolated-world predicate against synthetic, changing controls.
let control = 'search'
guest.executeJavaScriptInIsolatedWorld = async (_id: number, [{code}]: {code: string}[]) => {
    const node = { type: control, textContent: '', matches: () => true, getClientRects: () => [1], getAttribute: () => '' }
    return Function('document', `return ${code}`)({ querySelectorAll: () => [node] })
}
const { checkBrowserPrivacy } = await import('../src/main/browser-sensitive-handoff')
await checkBrowserPrivacy(guest)
for (control of ['password','one-time-code','passkey','consent']) {
    await assert.rejects(checkBrowserPrivacy(guest), /paused/)
    assert.ok(handBackSensitiveBrowser(guest, sensitiveBrowserState(guest).epoch))
}
recording.dispose()
await broker.dispose()
console.log('Synthetic handoff, grant, capture, recording and input checks passed.')
