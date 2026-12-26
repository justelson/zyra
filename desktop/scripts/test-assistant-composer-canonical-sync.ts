import assert from 'node:assert/strict'
import { reconcileAssistantComposerCanonicalConfiguration as reconcile, retainAssistantComposerCanonicalConfiguration as retain } from '../src/renderer/src/pages/assistant/assistant-composer-canonical-sync'

const original = { model: 'provider/model-a', runtimeMode: 'approval-required' as const, effort: 'medium' as const, fastModeEnabled: true }
const stored = { ...original, draft: 'Keep this unsent message', contextFiles: [{ id: 'image', path: '/image.png' }] }
assert.deepEqual(reconcile(original, { ...original, runtimeMode: 'full-access' }, stored), { runtimeMode: 'full-access' }, 'terminal permission updates replace previously persisted desktop values')
const historyUpdate = { ...original, model: 'provider/model-b', effort: 'high' as const, fastModeEnabled: false }
assert.deepEqual(reconcile(original, historyUpdate, stored), { model: 'provider/model-b', effort: 'high' }, 'model and thinking sync without replaying turn speed')
assert.deepEqual(reconcile(original, original, { ...stored, model: 'provider/pending-model', runtimeMode: 'full-access' }), {}, 'unchanged server values must not overwrite an unsent desktop choice')
assert.deepEqual(reconcile(undefined, original, { model: 'provider/new-chat-choice' }), { runtimeMode: 'approval-required', effort: 'medium' }, 'first hydration preserves explicit new-chat overrides while filling absent fields')
assert.deepEqual(reconcile(original, {}, stored), {}, 'partial/loading payloads are not configuration resets')
const { fastModeEnabled: _priorSpeed, ...canonical } = original
assert.deepEqual(reconcile({}, original, stored), canonical, 'a newly loaded canonical configuration is authoritative after initial loading')
assert.deepEqual(reconcile(undefined, original, stored), {}, 'switching chats initializes a separate canonical baseline and keeps its pending configuration')
assert.equal(stored.draft, 'Keep this unsent message')
assert.equal(stored.contextFiles[0].path, '/image.png')
assert.deepEqual(Object.keys(reconcile(original, { ...original, model: 'provider/model-b' }, stored)), ['model'], 'canonical sync never patches drafts or attachments')
assert.deepEqual(reconcile(retain(original, { model: undefined }), original, { ...stored, model: 'provider/pending-model' }), {}, 'a transient partial snapshot cannot erase the baseline and overwrite pending edits on rehydration')
assert.deepEqual(reconcile(undefined, original, {}), canonical, 'reopening an existing connected chat uses canonical values instead of last-used storage')
assert.deepEqual(reconcile(original, { ...original, model: 'provider/intermediate', runtimeMode: 'edits-only', effort: 'high' }, {}, { model: 'provider/latest-choice' }), { runtimeMode: 'edits-only' }, 'an older model acknowledgement cannot replace a newer optimistic selection; unrelated permission changes still arrive')
const { validateAssistantSessionConfiguration: validate } = await import('../src/shared/assistant/session-configuration')
const { createAssistantComposerConfigurationPublisher: publisher } = await import('../src/renderer/src/pages/assistant/assistant-composer-configuration-publisher')
const owner = { sessionId: 'session-a', threadId: 'thread-a' }
assert.deepEqual(validate({ ...owner, runtimeMode: 'auto-review' }), { ...owner, runtimeMode: 'auto-review' }, 'permission-only patches contain no model/default fields')
assert.deepEqual(validate({ ...owner, model: ' provider/model-b ', effort: 'high' }), { ...owner, model: 'provider/model-b', effort: 'high' })
for (const invalid of [{}, { ...owner }, { ...owner, runtimeMode: 'unsafe' }, { ...owner, model: '' }, { ...owner, effort: 'unknown' }, { ...owner, runtimeMode: 'full-access', systemPrompt: 'unexpected' }]) {
    assert.throws(() => validate(invalid))
}
const calls: string[] = []
let release: (() => void) | undefined
const transport = publisher(async input => {
    calls.push(input.model || input.runtimeMode || '')
    if (calls.length === 1) await new Promise<void>(resolve => { release = resolve })
    return { success: true }
})
const first = transport({ ...owner, runtimeMode: 'edits-only' })
const second = transport({ ...owner, model: 'provider/model-b' })
await new Promise(resolve => setTimeout(resolve, 0))
assert.deepEqual(calls, ['edits-only'], 'later changes wait for the earlier canonical write')
assert.deepEqual(transport.pending(owner.sessionId, owner.threadId), { runtimeMode: 'edits-only', model: 'provider/model-b' })
release?.()
await Promise.all([first, second])
assert.deepEqual(calls, ['edits-only', 'provider/model-b'])
assert.deepEqual(transport.pending(owner.sessionId, owner.threadId), {}, 'acknowledged choices release their optimistic guard')
let attempts = 0
const recover = publisher(async () => ++attempts === 1 ? { success: false, error: 'Unavailable' } : { success: true })
await assert.rejects(recover({ ...owner, runtimeMode: 'edits-only' }), /Unavailable/)
await recover({ ...owner, model: 'provider/model-b' })
assert.equal(attempts, 2, 'one rejected request cannot poison future configuration edits')
let releaseOlder: (() => void) | undefined
let releaseNewer: (() => void) | undefined
const modelQueue = publisher(async input => {
    await new Promise<void>(resolve => { if (input.model === 'older') releaseOlder = resolve; else releaseNewer = resolve })
    return { success: true }
})
const older = modelQueue({ ...owner, model: 'older' })
const newer = modelQueue({ ...owner, model: 'newer' })
await new Promise(resolve => setTimeout(resolve, 0))
assert.deepEqual(modelQueue.pending(owner.sessionId, owner.threadId), { model: 'newer' })
releaseOlder?.()
await older
await new Promise(resolve => setTimeout(resolve, 0))
assert.deepEqual(modelQueue.pending(owner.sessionId, owner.threadId), { model: 'newer' }, 'older completion must not clear the newer same-field revision')
assert.deepEqual(reconcile(original, { ...original, model: 'older' }, {}, modelQueue.pending(owner.sessionId, owner.threadId)), {}, 'older canonical acknowledgement stays hidden while the newer model is pending')
releaseNewer?.()
await newer
assert.deepEqual(modelQueue.pending(owner.sessionId, owner.threadId), {})
// Speed is optimistic in the picker, but a rejected write must return to
// this thread's confirmed tier, including Standard (false).
{
    let selected: boolean | 'ultrafast' = true
    const speed = publisher(async () => ({ success: false, error: 'Owner only' }), update => { selected = update(selected) })
    speed.observeSpeed(owner.sessionId, owner.threadId, false)
    await assert.rejects(speed({ ...owner, codexServiceTier: 'priority' }), /Owner only/)
    assert.equal(selected, false)
    speed.observeSpeed(owner.sessionId, owner.threadId, 'ultrafast')
    await assert.rejects(speed({ ...owner, codexServiceTier: 'default' }))
    assert.equal(selected, 'ultrafast')
}
{
    let selected: boolean | 'ultrafast' = 'ultrafast'
    const speed = publisher(async input => {
        if (input.codexServiceTier === 'priority') return { success: true }
        throw new Error('Offline')
    }, update => { selected = update(selected) })
    speed.observeSpeed(owner.sessionId, owner.threadId, false)
    const fast = speed({ ...owner, codexServiceTier: 'priority' })
    const ultra = speed({ ...owner, codexServiceTier: 'ultrafast' })
    await fast
    await assert.rejects(ultra, /Offline/)
    assert.equal(selected, true, 'the previous accepted choice counts before its broadcast arrives')
}
{
    let selected: boolean | 'ultrafast' = true
    let restores = 0
    const speed = publisher(async () => ({ success: false }), update => { restores++; selected = update(selected) })
    speed.observeSpeed(owner.sessionId, owner.threadId, false)
    const earlier = speed({ ...owner, codexServiceTier: 'priority' })
    const latest = speed({ ...owner, codexServiceTier: 'priority' })
    speed.observeSpeed(owner.sessionId, owner.threadId, 'ultrafast')
    await Promise.all([assert.rejects(earlier), assert.rejects(latest)])
    assert.equal(restores, 1, 'a later edit owns the rollback even for identical tiers')
    assert.equal(selected, 'ultrafast', 'a terminal update while pending becomes the new baseline')
    const moved = speed({ ...owner, codexServiceTier: 'ultrafast' })
    speed.observeSpeed(owner.sessionId, 'thread-b', true)
    await assert.rejects(moved)
    assert.equal(restores, 1, 'a rejected update cannot reach another thread in the same session')
    speed.observeSpeed(owner.sessionId, owner.threadId, false)
    const changed = speed({ ...owner, codexServiceTier: 'ultrafast' })
    selected = true
    await assert.rejects(changed)
    assert.equal(selected, true, 'a later local choice survives the previous failure')
    const beforeClose = restores
    const closed = speed({ ...owner, codexServiceTier: 'priority' })
    speed.observeSpeed(null)
    await assert.rejects(closed)
    assert.equal(restores, beforeClose, 'closing the composer releases the rollback target')
}
{
    let selected: boolean | 'ultrafast' = false
    const firstWrite = Promise.withResolvers<{ success: boolean }>()
    const speed = publisher(async input => {
        if (input.codexServiceTier === 'priority') return firstWrite.promise
        return { success: input.codexServiceTier !== 'default' }
    }, update => { selected = update(selected) })
    speed.observeSpeed(owner.sessionId, owner.threadId, false)
    const fast = speed({ ...owner, codexServiceTier: 'priority' })
    const ultra = speed({ ...owner, codexServiceTier: 'ultrafast' })
    const standard = speed({ ...owner, codexServiceTier: 'default' })
    await new Promise<void>(resolve => setImmediate(resolve))
    speed.observeSpeed(owner.sessionId, owner.threadId, true)
    firstWrite.resolve({ success: true })
    await Promise.all([fast, ultra, assert.rejects(standard)])
    assert.equal(selected, 'ultrafast', 'the queued Ultra Fast acknowledgement supersedes the earlier Fast broadcast')
}
{
    let selected: boolean | 'ultrafast' = false
    const inFlight = Promise.withResolvers<{ success: boolean }>()
    const speed = publisher(async input => input.codexServiceTier === 'priority' ? inFlight.promise : { success: false },
        update => { selected = update(selected) })
    speed.observeSpeed(owner.sessionId, owner.threadId, false)
    const fast = speed({ ...owner, codexServiceTier: 'priority' })
    const standard = speed({ ...owner, codexServiceTier: 'default' })
    await new Promise<void>(resolve => setImmediate(resolve))
    speed.observeSpeed(owner.sessionId, owner.threadId, 'ultrafast')
    inFlight.resolve({ success: true })
    await Promise.all([fast, assert.rejects(standard)])
    assert.equal(selected, 'ultrafast', 'a host change during transport takes precedence over an older acknowledgement')
}
{
    type Speed = boolean | 'ultrafast'
    const deferred: Array<(current: Speed) => Speed> = []
    const speed = publisher(async () => ({ success: false }), update => deferred.push(update))
    speed.observeSpeed(owner.sessionId, owner.threadId, false)
    await assert.rejects(speed({ ...owner, codexServiceTier: 'priority' }))
    speed.observeSpeed(owner.sessionId, 'thread-b', true)
    assert.equal(deferred[0]!(true), true, 'a rollback applied after navigation must leave the new thread alone')
    speed.observeSpeed(owner.sessionId, owner.threadId, 'ultrafast')
    assert.equal(deferred[0]!(true), true, 'revisiting the original thread does not revive a deferred rollback')
    await assert.rejects(speed({ ...owner, codexServiceTier: 'priority' }))
    const again = speed({ ...owner, codexServiceTier: 'priority' })
    assert.equal(deferred[1]!(true), true, 'a newer selection of the same tier supersedes an enqueued rollback')
    await assert.rejects(again)
    assert.equal(deferred[2]!(true), 'ultrafast', 'the latest rejected choice still rolls back on its original visit')
}
console.log('Composer canonical synchronization and rejected speed changes passed')
