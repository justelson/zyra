import assert from 'node:assert/strict'
import { startLiveDictation } from '../src/renderer/src/pages/assistant/assistant-live-dictation'

const sent: any[] = [], history: unknown[] = [], previews: string[] = []
let failures = 0
const channel = { bufferedAmount: 0, send: (s: string) => sent.push(JSON.parse(s)) } as unknown as RTCDataChannel
const deliver = (type: string, data = {}) => channel.onmessage!.call(channel, { data: JSON.stringify({ type, ...data }) } as MessageEvent)
class Peer {
    createDataChannel() { return channel }
    close() {}
    addTransceiver() {}
    createOffer() { return {} }
    localDescription = { sdp: 'offer' }
    setLocalDescription() {}
    setRemoteDescription() {}
}
Object.assign(globalThis, { RTCPeerConnection: Peer, window: { devscope: { assistant: {
    openDictation: async () => ({ success: true, sdp: 'answer' }),
    finishDictation: async (_id: string, value: unknown) => { if (value) history.push(value) }
} } } })
const chunks = [new Int16Array([1, 2])]
const begin = () => startLiveDictation(chunks, text => previews.push(text), () => failures++)!
const recording = { audioBase64: 'test', mimeType: 'audio/wav' as const, durationMs: 100, sampleRateHz: 24000 as const }
const run = begin()
await new Promise(resolve => setTimeout(resolve, 0))
run.pump()
assert.equal(sent.length, 0)
deliver('session.updated', { session: { type: 'transcription', audio: { input: { transcription: { model: 'gpt-live-transcribe' } } } } })
chunks.push(new Int16Array([3, 4]))
run.pump(); run.pump()
assert.deepEqual(sent.map(s => s.audio), ['AQACAA==', 'AwAEAA=='])
for (const delta of [' Please', ' keep', ' keep', 'ing']) deliver('conversation.item.input_audio_transcription.delta', { delta })
assert.equal(previews.at(-1), ' Please keep keeping')
assert.equal(history.length, 0)
const done = run.finish(recording)
run.pump()
assert.equal(sent.filter(s => s.type === 'input_audio_buffer.commit').length, 1)
deliver('conversation.item.input_audio_transcription.completed', { transcript: 'Please keep keeping.' })
assert.equal(await done, 'Please keep keeping.')
assert.equal(history.length, 1)
const lost = begin()
deliver('error')
assert.equal(await lost.finish(recording), null)
assert.equal(failures, 1)
const discarded = begin(); discarded.cancel()
deliver('conversation.item.input_audio_transcription.delta', { delta: 'late' })
assert.equal(await discarded.finish(recording), null)
assert.equal(previews.length, 4)
assert.equal(history.length, 1)
const delayed = begin()
deliver('session.updated', { session: { type: 'transcription', audio: { input: { transcription: { model: 'gpt-live-transcribe' } } } } })
deliver('conversation.item.input_audio_transcription.delta', { delta: 'Keep this' })
const waiting = delayed.finish(recording)
deliver('conversation.item.input_audio_transcription.delta', { delta: ' last sentence' })
assert.equal(previews.at(-1), 'Keep this last sentence', 'words in flight remain visible after Stop')
deliver('conversation.item.input_audio_transcription.completed', { transcript: 'Keep this.' })
assert.equal(await waiting, null, 'recover from the whole recording instead of accepting a truncated final')
assert.equal(history.length, 1, 'a stale completion is never saved as a finished note')
for (const level of [0, 2200]) {
    const tail = begin()
    deliver('session.updated', { session: { type: 'transcription', audio: { input: { transcription: { model: 'gpt-live-transcribe' } } } } })
    deliver('conversation.item.input_audio_transcription.delta', { delta: 'First sentence' })
    chunks.push(new Int16Array(6000).fill(level))
    const result = tail.finish(recording)
    deliver('conversation.item.input_audio_transcription.completed', { transcript: 'First sentence.' })
    assert.equal(await result, level ? null : 'First sentence.', 'only unexplained audio after an unchanged preview needs recovery')
}
console.log('Live dictation: ordered audio, delayed words, one commit, stale completion recovery, silence and discard passed')
