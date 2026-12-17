import assert from 'node:assert/strict'
import { startLiveDictation } from '../src/renderer/src/pages/assistant/assistant-live-dictation'

const sent: any[] = [], history: unknown[] = [], previews: string[] = []
let failures = 0, releases = 0, closed = 0
const channel = { bufferedAmount: 0, send: (s: string) => sent.push(JSON.parse(s)) } as unknown as RTCDataChannel
const deliver = (type: string, data = {}) => channel.onmessage!.call(channel, { data: JSON.stringify({ type, ...data }) } as MessageEvent)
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
    finishDictation: async (_id: string, value: unknown) => { releases++; if (value) history.push(value) }
} } } })
const chunks = [new Int16Array([1, 2])]
const begin = () => startLiveDictation(chunks, text => previews.push(text), () => failures++)!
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
run.cancel(); run.cancel()
chunks.push(new Int16Array([5, 6]))
run.pump()
deliver('conversation.item.input_audio_transcription.delta', { delta: ' late' })
deliver('conversation.item.input_audio_transcription.completed', { transcript: 'Late completion' })
assert.equal(sent.length, 2, 'no commit or additional audio after Stop')
assert.equal(closed, 1)
assert.equal(releases, 1)
assert.equal(previews.at(-1), ' Please keep keeping', 'Stop freezes the live text')
assert.equal(history.length, 0, 'only whole-note transcription should create history')
assert.equal(failures, 0)
const lost = begin()
deliver('error'); lost.cancel()
assert.equal(failures, 1)
const discarded = begin(); discarded.cancel()
deliver('conversation.item.input_audio_transcription.delta', { delta: 'late' })
assert.equal(previews.length, 4)
assert.equal(closed, 3)
console.log('Live dictation: ordered audio, synchronous release, frozen preview, ignored late results and discard passed')
