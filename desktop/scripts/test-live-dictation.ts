import assert from 'node:assert/strict'
import { startLiveDictation } from '../src/renderer/src/pages/assistant/assistant-live-dictation'

const sent: any[] = [], history: unknown[] = [], previews: string[] = []
let failures = 0, releases = 0, closed = 0
const channel = { bufferedAmount: 0, send: (s: string) => sent.push(JSON.parse(s)) } as unknown as RTCDataChannel
const deliver = (type: string, data = {}) => channel.onmessage?.call(channel, { data: JSON.stringify({ type, ...data }) } as MessageEvent)
class Peer {
    createDataChannel() { return channel }
    close() { closed++ }
    addTransceiver() {}
    createOffer() { return {} }
    localDescription = { sdp: 'offer' }
    setLocalDescription() {}
    setRemoteDescription() {}
}
Object.assign(globalThis, { RTCPeerConnection: Peer, window: { devscope: { assistant: {
    openDictation: async () => ({ success: true, sdp: 'answer' }),
    finishDictation: async (_id: string, value: unknown) => { releases++; if (value) history.push(value); return { success: true } }
} } } })
const chunks = [new Int16Array([1, 2])]
const begin = () => startLiveDictation(chunks, text => previews.push(text), () => failures++)!
const run = begin()
await new Promise(resolve => setTimeout(resolve, 0))
run.pump()
assert.equal(sent.length, 0)
const configured = { session: { type: 'transcription', audio: { input: { transcription: { model: 'gpt-live-transcribe' }, turn_detection: null } } } }
deliver('session.created', configured)
assert.deepEqual(sent, [{ type: 'input_audio_buffer.append', audio: 'AQACAA==' }], 'a configured initial session drains the backlog immediately')
deliver('session.updated', configured)
assert.equal(sent.length, 1, 'acknowledgement must not replay the backlog')
chunks.push(new Int16Array([3, 4]))
run.pump(); run.pump()
assert.deepEqual(sent.map(s => s.audio), ['AQACAA==', 'AwAEAA=='])
for (const delta of [' Please', ' keep', ' keep', 'ing']) deliver('conversation.item.input_audio_transcription.delta', { delta })
assert.equal(previews.at(-1), ' Please keep keeping')
assert.equal(history.length, 0)
run.cancel(); run.cancel()
chunks.push(new Int16Array([5, 6]))
run.pump()
deliver('conversation.item.input_audio_transcription.delta', { delta: ' late' })
deliver('conversation.item.input_audio_transcription.completed', { transcript: 'Late completion' })
assert.equal(sent.length, 2, 'no commit or additional audio after Cancel')
assert.equal(closed, 1)
assert.equal(releases, 1)
assert.equal(previews.at(-1), ' Please keep keeping', 'Cancel freezes the live text')
assert.equal(history.length, 0, 'Cancel cannot create history')
assert.equal(failures, 0)
const lost = begin()
deliver('error'); lost.cancel()
assert.equal(failures, 1)
const discarded = begin(); discarded.cancel()
deliver('conversation.item.input_audio_transcription.delta', { delta: 'late' })
assert.equal(previews.length, 4)
assert.equal(closed, 3)
const before = sent.length
const pending = begin()
await new Promise(resolve => setTimeout(resolve, 0))
deliver('session.created', { session: { ...configured.session, type: 'realtime' } })
deliver('session.created', { session: { type: 'transcription' } })
pending.pump()
assert.equal(sent.length, before, 'unconfigured initial sessions cannot receive audio')
assert.equal(failures, 1, 'a later update can still confirm the requested transcription session')
deliver('session.updated', configured)
pending.pump()
assert.deepEqual(sent.slice(before).map(s => s.audio), ['AQACAA==', 'AwAEAA==', 'BQAGAA=='])
pending.cancel()

const rejected = begin()
await new Promise(resolve => setTimeout(resolve, 0))
deliver('session.updated', { session: { type: 'transcription', audio: { input: { transcription: { model: 'other' } } } } })
deliver('session.created', configured)
rejected.pump()
assert.equal(failures, 2, 'a mismatched update ends live dictation')
assert.equal(sent.length, before + 3, 'late readiness after rejection cannot send audio')
assert.equal(history.length, 0)
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const committed = (item_id: string) => deliver('input_audio_buffer.committed', { item_id })
const complete = (item_id: string, transcript: string) =>
    deliver('conversation.item.input_audio_transcription.completed', { item_id, transcript, content_index: 0 })
const commits = () => sent.filter(event => event.type === 'input_audio_buffer.commit').length
const finalizing = begin()
await tick()
deliver('session.created', configured)
deliver('conversation.item.input_audio_transcription.delta', { item_id: 'turn-1', delta: 'Keep the' })
const final = finalizing.finish()
assert.equal(finalizing.finish(), final, 'double Stop shares a single completion')
assert.equal(commits(), 1)
complete('other', 'Unrelated words')
await tick()
assert.equal(history.length, 0, 'wait for the acknowledgement and its own completion')
committed('turn-1')
complete('turn-1', ' Keep the last words. ')
complete('turn-1', 'Do not send twice')
assert.deepEqual(await final, { success: true, text: 'Keep the last words.' })
assert.deepEqual(history, [{ transcript: 'Keep the last words.', durationMs: 1 }], 'save only text and duration locally on success')

// A short utterance can end before signaling and before the last queued
// frame has room in the data channel. Neither event may lose the tail.
const delayed = begin()
await tick()
const base = sent.length
const queued = delayed.finish()
Object.assign(channel, { bufferedAmount: 300 * 1024 })
deliver('session.created', configured)
assert.equal(sent.length, base)
Object.assign(channel, { bufferedAmount: 0 })
channel.onbufferedamountlow!.call(channel, {} as Event)
delayed.pump()
assert.deepEqual(sent.slice(base).map(e => e.audio || e.type), ['AQACAA==', 'AwAEAA==', 'BQAGAA==', 'input_audio_buffer.commit'])
complete('late', 'Last word from the same session')
await tick()
assert.equal(history.length, 1, 'a transcript cannot authorize itself')
committed('late')
assert.deepEqual(await queued, { success: true, text: 'Last word from the same session' })
assert.equal(history.length, 2)

const readyTurn = async () => {
    const next = begin()
    await tick()
    deliver('session.updated', configured)
    return next
}
const cancelled = await readyTurn()
const abandoned = cancelled.finish()
committed('cancel')
cancelled.cancel()
complete('cancel', 'Do not send')
assert.deepEqual(await abandoned, { success: false, reason: 'cancelled' })

const silent = await readyTurn()
const empty = silent.finish()
committed('empty')
complete('empty', '   ')
assert.deepEqual(await empty, { success: false, reason: 'empty' })

const interrupted = await readyTurn()
const stopped = interrupted.finish()
deliver('conversation.item.input_audio_transcription.failed', { item_id: 'failed' })
committed('failed')
assert.deepEqual(await stopped, { success: false, reason: 'failed' })

const disconnected = await readyTurn()
channel.onclose!.call(channel, {} as Event)
assert.deepEqual(await disconnected.finish(), { success: false, reason: 'failed' }, 'a failed stream never commits a partial draft')

const idle = await readyTurn()
const realTimeout = globalThis.setTimeout
let deadline!: () => void
let timeoutMs = 0
try {
    globalThis.setTimeout = ((callback: () => void, ms: number) => {
        deadline = callback
        timeoutMs = ms
        return 0
    }) as typeof setTimeout
    const stalled = idle.finish()
    committed('missing')
    complete('different', 'Ignore')
    assert.ok(timeoutMs > 0 && timeoutMs <= 10_000, 'finalization has a short deadline')
    deadline()
    complete('missing', 'Too late')
    assert.deepEqual(await stalled, { success: false, reason: 'timeout' })
} finally { globalThis.setTimeout = realTimeout }
assert.equal(history.length, 2, 'empty, cancelled, failed and timed-out speech never become completed notes')
const noFrames = startLiveDictation([], () => {}, () => failures++)!
assert.deepEqual(await noFrames.finish(), { success: false, reason: 'no-audio' })
const big = startLiveDictation([new Int16Array(96_000).fill(123)], () => {}, () => failures++)!
await tick()
const bigStart = sent.length
deliver('session.updated', configured)
const longResult = big.finish()
committed('long')
complete('long', 'Four seconds')
assert.ok((await longResult).success)
assert.equal(sent.slice(bigStart, -1).reduce((total, event) => total + atob(event.audio).length, 0), 192_000)
assert.deepEqual(history.at(-1), { transcript: 'Four seconds', durationMs: 4_000 })
const bridge = window.devscope.assistant
const originalFinish = bridge.finishDictation
bridge.finishDictation = async () => ({ success: false, error: 'History unavailable' })
const failedSave = await readyTurn()
const unsaved = failedSave.finish()
committed('unsaved')
complete('unsaved', 'Keep the confirmed text.')
assert.deepEqual(await unsaved, { success: false, reason: 'history', text: 'Keep the confirmed text.' })
bridge.finishDictation = originalFinish
console.log('Live dictation passed for one matched final, delayed signaling, backpressure, cancellation, deadlines and empty or failed speech')
