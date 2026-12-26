import assert from 'node:assert/strict'
import { AgentControlBroker } from '../src/main/agent-control/agent-control-broker'
import { FakeControlDriver } from '../src/main/agent-control/drivers/fake-driver'

class RestoringWindowsDriver extends FakeControlDriver {
    private opened = false
    actionCalls = 0

    constructor() {
        super('windows-window')
    }

    override async openApp(application: string) {
        this.opened = true
        return await super.openApp(application)
    }

    override async listWindows() {
        return this.opened ? await super.listWindows() : []
    }

    override async observe(target: any, options: any) {
        const observation = await super.observe(target, options)
        return {
            ...observation,
            title: '*Restored document - Fixture',
            elements: observation.elements.map((element) => element.name === 'Smoke input'
                ? { ...element, value: 'existing user text' }
                : element)
        }
    }

    override async act(target: any, action: any, context: any) {
        this.actionCalls += 1
        return await super.act(target, action, context)
    }
}

const driver = new FakeControlDriver()
const windowsDriver = new FakeControlDriver('windows-window')
const broker = new AgentControlBroker({ drivers: [driver, windowsDriver] })
const targetId = broker.targets.createTargetId('zyra-browser')
broker.registerTarget({ target: { kind: 'zyra-browser', targetId, tabId: 'browser:test', sessionMode: 'normal', ownerThreadId: 'thread:test', guestIdentity: 'guest:test', origin: 'http://127.0.0.1' }, driver, trustedIdentity: {} })
const principal = { type: 'root' as const, threadId: 'thread:test', turnId: 'turn:test' }
const listed = await broker.handleToolOperation(principal, { operation: 'list_targets', targetKind: 'zyra-browser' })
assert.equal((listed.targets as unknown[]).length, 1)
const openedWindowsApp = await broker.handleToolOperation(principal, { operation: 'open_app', application: 'Fixture' }) as any
assert.equal(openedWindowsApp.applicationName, 'Fixture')
assert.equal(openedWindowsApp.launched, false, 'an already-running matching app is reused instead of opening a duplicate window')
assert.equal(openedWindowsApp.windows.length, 1, 'opening a registered app returns its matching opaque window candidate')
broker.revokePrincipal(principal, 'Opening-only turn completed.')
assert.equal(windowsDriver.idleReleaseCallCount(), 1, 'an opening-only turn shuts down an unretained helper immediately')
await assert.rejects(
    () => broker.handleToolOperation(principal, { operation: 'list_windows' }),
    /requires the application requested by the user/,
    'model-facing enumeration cannot expose unrelated ambient windows'
)
const unselectedWindows = await broker.handleToolOperation(principal, { operation: 'list_windows', query: 'Fixture' }) as any
assert.equal(unselectedWindows.windows[0].targetId, undefined, 'enumeration cannot select a Windows target implicitly')
await assert.rejects(() => broker.handleToolOperation({
    type: 'agent', fleetId: 'fleet:test', agentRunId: 'agent:test', parentThreadId: principal.threadId
}, {
    operation: 'request_grant',
    windowToken: unselectedWindows.windows[0].windowToken,
    capabilities: ['observe.structure']
}), { code: 'CONTROL_CAPABILITY_DENIED', message: 'Only the root agent may acquire Windows applications or targets.' }, 'child-agent target acquisition is rejected by the root-only policy')
const windowRequestPromise = broker.handleToolOperation(principal, {
    operation: 'request_grant',
    windowToken: unselectedWindows.windows[0].windowToken,
    capabilities: ['observe.structure', 'pointer.click', 'keyboard.type', 'keyboard.key'],
    durationMs: 30_000,
    maxActions: 5
}) as Promise<any>
await new Promise((resolve) => setImmediate(resolve))
const pendingWindow = broker.grants.listPending()[0]
assert(pendingWindow, 'an agent-selected Windows candidate must wait for approval in chat')
assert.equal(windowsDriver.retainedTargetCount(), 1, 'the on-demand helper remains available only while the task is pending or active')
const selectedWindow = broker.state().targets.find((entry) => entry.kind === 'windows-window')
assert(selectedWindow?.kind === 'windows-window')
assert.equal(selectedWindow.title, 'Fixture editor', 'the exact selected window is available to the chat approval surface')
const windowGrant = broker.approvePendingGrant({
    pendingRequestId: pendingWindow.requestId,
    targetId: pendingWindow.targetId,
    capabilities: pendingWindow.capabilities,
    durationMs: 30_000,
    maxActions: 5
})
const windowRequest = await windowRequestPromise
assert.equal(windowRequest.grant.grantId, windowGrant.grantId)
assert.equal(windowRequest.grant.targetId, selectedWindow.targetId, 'one request selects and grants the requested Windows target')
assert.equal(windowRequest.observation.revision, 1, 'Windows access returns the initial current observation without another model round trip')
await assert.rejects(() => broker.handleToolOperation(principal, {
    operation: 'act_sequence',
    version: 1,
    requestId: 'sequence:critical',
    grantId: windowGrant.grantId,
    targetId: selectedWindow.targetId,
    observationRevision: windowRequest.observation.revision,
    steps: [{ type: 'click', role: 'button', name: 'Confirm purchase', sideEffect: 'none' }]
}), /canonical side-effect review/, 'semantic sequences cannot bypass critical action review')
await assert.rejects(() => broker.handleToolOperation(principal, {
    operation: 'act_sequence',
    version: 1,
    requestId: 'sequence:sensitive',
    grantId: windowGrant.grantId,
    targetId: selectedWindow.targetId,
    observationRevision: windowRequest.observation.revision,
    steps: [{ type: 'type', name: 'Password', text: 'never', replace: true, sideEffect: 'none' }]
}), /found 0/, 'role-free exact-name resolution still excludes sensitive controls')
const sequence = await broker.handleToolOperation(principal, {
    operation: 'act_sequence',
    version: 1,
    requestId: 'sequence:test',
    grantId: windowGrant.grantId,
    targetId: selectedWindow.targetId,
    observationRevision: windowRequest.observation.revision,
    steps: [
        { type: 'type', role: 'edit', name: 'Smoke input', text: 'seed', replace: true, sideEffect: 'none' },
        { type: 'key', key: 'A', modifiers: ['Ctrl'], sideEffect: 'none' },
        { type: 'type', role: 'edit', name: 'Smoke input', text: 'replacement', replace: false, sideEffect: 'none' },
        { type: 'click', role: 'button', name: 'Apply smoke input', sideEffect: 'none' }
    ]
}) as any
assert.equal(sequence.completedSteps, 4)
assert.equal(sequence.observation.revision, 5, 'each semantic sequence step produces the next fresh observation internally')
const repeatedSelection = await broker.selectWindow(unselectedWindows.windows[0].windowToken)
assert.equal(repeatedSelection.targetId, selectedWindow.targetId, 'selecting the same live window reuses its opaque target')
const selectedWindows = await broker.handleToolOperation(principal, { operation: 'list_windows', query: 'Fixture' }) as any
assert.equal(selectedWindows.windows[0].targetId, selectedWindow.targetId, 'the selected target remains discoverable during the app session')
broker.revokeGrant(windowGrant.grantId)
assert.equal(windowsDriver.retainedTargetCount(), 0, 'ending the task releases the Windows helper lifecycle')
const directAppAccess = await broker.handleToolOperation(principal, {
    operation: 'use_app',
    application: 'Fixture',
    capabilities: ['observe.structure', 'pointer.click', 'keyboard.type'],
    durationMs: 30_000,
    maxActions: 3,
    requestId: 'use-app:sequence',
    steps: [
        { type: 'type', name: 'Smoke input', text: 'one call', replace: true, sideEffect: 'none' },
        { type: 'click', role: 'button', name: 'Apply smoke input', sideEffect: 'none' }
    ]
}, undefined, { permissionMode: 'full-access' }) as any
assert.equal(directAppAccess.launched, false, 'one-call app access reuses the exact running app')
assert.equal(directAppAccess.sequence.completedSteps, 2, 'one-call app access may run an already-clear routine sequence')
assert.equal(directAppAccess.sequence.previousRevision, 6, 'the embedded sequence starts from the granted initial observation')
assert.equal(directAppAccess.observation.revision, 8, 'the combined call returns its latest observation')
assert.deepEqual(directAppAccess.observation.elements.map((element: any) => element.name), ['Smoke input'], 'combined calls return changed, focused, and readback elements instead of repeating unchanged controls')
await assert.rejects(() => broker.handleToolOperation(principal, {
    operation: 'use_app',
    application: 'Fixture',
    capabilities: ['observe.structure', 'pointer.click'],
    durationMs: 30_000,
    maxActions: 3,
    requestId: 'use-app:critical',
    steps: [{ type: 'click', role: 'button', name: 'Confirm purchase', sideEffect: 'none' }]
}, undefined, { permissionMode: 'full-access' }), /found 0/, 'Full access still requires the named control to exist')
assert.notEqual(broker.grants.list().find((entry) => entry.grantId === directAppAccess.grant.grantId)?.state, 'active', 'new exact app access never leaves an older Windows grant active for the same turn')
assert.equal(windowsDriver.retainedTargetCount(), 0, 'a rejected embedded sequence revokes its otherwise unusable grant')

const restoringWindowsDriver = new RestoringWindowsDriver()
const restoringBroker = new AgentControlBroker({ drivers: [restoringWindowsDriver] })
await assert.rejects(() => restoringBroker.handleToolOperation(principal, {
    operation: 'use_app',
    application: 'Fixture',
    capabilities: ['observe.structure', 'keyboard.type'],
    durationMs: 30_000,
    maxActions: 3,
    requestId: 'use-app:restored-document',
    steps: [{ type: 'type', role: 'edit', name: 'Smoke input', text: 'must not be typed', replace: false, sideEffect: 'none' }]
}, undefined, { permissionMode: 'full-access' }), (error: any) => (
    error.code === 'CONTROL_TARGET_BLOCKED'
    && /restored existing or unreadable text/.test(error.message)
))
assert.equal(restoringWindowsDriver.actionCalls, 0, 'a launched app that restores content is blocked before the first embedded action')
assert.equal(restoringBroker.grants.list().some((entry) => entry.state === 'active'), false, 'the blocked launched-app sequence revokes its new grant')
await restoringBroker.dispose()

const requestPromise = broker.handleToolOperation(principal, {
    operation: 'request_grant', targetId, capabilities: ['observe.structure'], durationMs: 30_000, maxActions: 2
}) as Promise<any>
const pending = broker.grants.listPending()[0]
assert(pending, 'grant approval must remain pending while the model tool call waits')
const grant = broker.approvePendingGrant({ pendingRequestId: pending.requestId, targetId, capabilities: pending.capabilities, durationMs: 30_000, maxActions: 2 })
const request = await requestPromise
assert.equal(request.pending, false)
assert.equal(request.grant.grantId, grant.grantId)
const observed = await broker.handleToolOperation(principal, { operation: 'observe', grantId: grant.grantId, targetId }) as any
assert.equal(observed.observation.targetId, targetId)
await assert.rejects(() => broker.handleToolOperation({ ...principal, turnId: 'turn:forged' }, { operation: 'observe', grantId: grant.grantId, targetId }), /another principal/)
await assert.rejects(() => broker.handleToolOperation(principal, { operation: 'raw_cdp' }), (error: any) => error.code === 'CONTROL_UNKNOWN_OPERATION')
const expiringAccess = await broker.handleToolOperation(principal, {
    operation: 'use_app', application: 'Fixture', capabilities: ['observe.structure'], durationMs: 1_000, maxActions: 2
}, undefined, { permissionMode: 'full-access' }) as any
assert.equal(windowsDriver.retainedTargetCount(), 1)
await new Promise((resolve) => setTimeout(resolve, 1_700))
assert.equal(expiringAccess.grant.state, 'expired', 'the broker expires idle grants without waiting for another read or action')
assert.equal(windowsDriver.retainedTargetCount(), 0, 'expiry releases the retained Windows helper target')
assert(broker.audit.list().some((event) => event.eventType === 'grant.expired' && event.grantId === expiringAccess.grant.grantId))
const expiringRequest = {
    operation: 'request_grant', targetId: selectedWindow.targetId, capabilities: ['observe.structure'], durationMs: 1_000, maxActions: 2
}

// Fire the pending request's timer early, without advancing the broker's periodic sweep.
const originalNow = Date.now
const originalTimers = { setTimeout, clearTimeout }
let now = Date.now()
type TestTimer = { callback: () => void; delay: number }
const timers = new Set<TestTimer>()
function fireExpiryTimer(expectedDelay: number) {
    assert.equal(timers.size, 1, 'a pending approval must keep exactly one expiry timer after an early wake-up')
    const [timer] = timers
    assert.equal(timer.delay, expectedDelay, 'a retry waits only for the remainder of the original deadline')
    timers.delete(timer)
    timer.callback()
}
try {
    Date.now = () => now
    Object.assign(globalThis, {
        setTimeout(callback: () => void, delay: number) {
            const timer = { callback, delay, unref: () => assert.fail('pending approval must keep the event loop alive') }
            timers.add(timer)
            return timer
        },
        clearTimeout(timer: TestTimer) { timers.delete(timer) }
    })
    const request = broker.handleToolOperation(principal, expiringRequest)
    const originalSweep = broker.grants.expire
    try {
        broker.grants.expire = () => assert.fail('an early timer must rearm before unrelated expiry hooks can run')
        now += 998
        fireExpiryTimer(1_000)
        now += 1
        fireExpiryTimer(2)
    } finally {
        broker.grants.expire = originalSweep
    }
    assert.equal(broker.grants.listPending().length, 1, 'early callbacks cannot expire a valid approval request')
    assert.equal(windowsDriver.retainedTargetCount(), 1)
    now += 1
    fireExpiryTimer(1)
    assert.equal(broker.grants.listPending().length, 0)
    assert.equal(windowsDriver.retainedTargetCount(), 0)
    assert.equal(timers.size, 0)
    await assert.rejects(request, { code: 'CONTROL_GRANT_EXPIRED' })

    const declined = broker.handleToolOperation(principal, expiringRequest)
    now += 999
    fireExpiryTimer(1_000)
    assert.equal(timers.size, 1)
    broker.rejectPendingGrant(broker.grants.listPending()[0].requestId)
    assert.equal(timers.size, 0, 'declining an approval clears the replacement timer')
    assert.equal(windowsDriver.retainedTargetCount(), 0)
    await assert.rejects(declined, { code: 'CONTROL_CANCELLED' })
} finally {
    Date.now = originalNow
    Object.assign(globalThis, originalTimers)
}

const expiringRequestPromise = broker.handleToolOperation(principal, expiringRequest)
await assert.rejects(expiringRequestPromise, /expired before approval/, 'pending grants expire and settle without relying on user input')
assert.equal(broker.grants.listPending().length, 0)
assert.equal(windowsDriver.retainedTargetCount(), 0, 'pending-grant expiry releases the Windows helper target')
await broker.dispose()
console.log('Agent control bounded bridge operations passed.')
