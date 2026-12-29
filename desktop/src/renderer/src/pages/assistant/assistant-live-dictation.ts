import { VOICE_RECORDING_SAMPLE_RATE_HZ } from '../../../../shared/assistant/voice-recording-limits'
import { createDictationTurn, type DictationTurnResult } from './assistant-dictation-turn'

export type LiveDictationResult = DictationTurnResult
    | { success: false; reason: 'cancelled' | 'timeout' | 'no-audio' | 'account' }
    | { success: false; reason: 'history'; text: string }

export type LiveDictation = {
    pump(): void
    finish(): Promise<LiveDictationResult>
    cancel(): void
}

const connectionTimeoutMs = 15_000
const finalTimeoutMs = 8_000
const maxSamplesPerMessage = 4096

/** The recording buffer is also the connection backlog. Never send a second RTP copy of the mic. */
export function startLiveDictation(chunks: Int16Array[], preview: (words: string) => void, unavailable: () => void): LiveDictation | null {
    const { openDictation, finishDictation } = window.devscope.assistant
    if (!openDictation || !finishDictation || typeof RTCPeerConnection === 'undefined') return null
    const id = crypto.randomUUID()
    const peer = new RTCPeerConnection()
    let events: RTCDataChannel
    try { events = peer.createDataChannel('oai-events', { ordered: true }) }
    catch { peer.close(); return null }

    const readTurn = createDictationTurn(preview)
    let ready = false, closed = false, opening = false, committed = false
    let cursor = 0, offset = 0, samples = 0
    let end: number | undefined
    let resolve!: (value: LiveDictationResult) => void
    const result = new Promise<LiveDictationResult>(done => { resolve = done })
    let timeout = setTimeout(() => fail('timeout'), connectionTimeoutMs)

    function close() {
        closed = true
        clearTimeout(timeout)
        events.onmessage = events.onerror = events.onclose = events.onbufferedamountlow = null
        peer.onconnectionstatechange = null
        peer.close()
    }

    function fail(reason: 'failed' | 'empty' | 'timeout' | 'cancelled' | 'no-audio' | 'account' = 'failed') {
        if (closed) return
        close()
        if (opening) void finishDictation!(id).catch(() => undefined)
        resolve({ success: false, reason })
        if (reason !== 'cancelled' && end === undefined) unavailable()
    }

    async function complete(text: string) {
        close()
        const durationMs = Math.max(1, Math.round(samples * 1000 / VOICE_RECORDING_SAMPLE_RATE_HZ))
        try {
            const saved = await finishDictation!(id, { transcript: text, durationMs })
            if (saved.success) {
                resolve({ success: true, text })
                return
            }
        } catch { /* A closed window or revoked grant cannot authorize a send. */ }
        resolve({ success: false, reason: 'history', text })
    }

    function pump() {
        if (!ready || closed || committed) return
        try {
            while (cursor < (end ?? chunks.length)) {
                if (events.bufferedAmount > 256 * 1024) return
                const chunk = chunks[cursor]
                const pcm = chunk.subarray(offset, offset + maxSamplesPerMessage)
                if (pcm.length) {
                    const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
                    events.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: btoa(String.fromCharCode(...bytes)) }))
                    samples += pcm.length
                    offset += pcm.length
                }
                if (offset === chunk.length) { cursor++; offset = 0 }
            }
            // The ordered channel puts this marker behind every accepted audio
            // frame, including a tail still queued when the user pressed Stop.
            if (end !== undefined) {
                if (!samples) return fail('no-audio')
                committed = true
                events.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
            }
        } catch { fail() }
    }

    function finish() {
        if (!closed && end === undefined) {
            end = chunks.length
            clearTimeout(timeout)
            timeout = setTimeout(() => fail('timeout'), finalTimeoutMs)
            if (!end) fail('no-audio')
            else pump()
        }
        return result
    }

    events.bufferedAmountLowThreshold = 64 * 1024
    events.onbufferedamountlow = pump
    events.onclose = events.onerror = () => fail()
    peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'failed' || peer.connectionState === 'closed') fail()
    }
    events.onmessage = event => {
        if (closed) return
        try {
            const message = JSON.parse(event.data)
            if (message.type === 'session.created' || message.type === 'session.updated') {
                const input = message.session?.audio?.input
                if (message.session?.type !== 'transcription' || input?.transcription?.model !== 'gpt-live-transcribe'
                    || input.turn_detection != null) {
                    // Signaling can apply the requested configuration after the initial event.
                    if (message.type === 'session.created' && !ready) return
                    return fail()
                }
                ready = true
                if (end === undefined) clearTimeout(timeout)
                pump()
                return
            }
            if (!ready && message.type !== 'error') return
            const turn = readTurn(message, committed)
            if (turn?.success) void complete(turn.text)
            else if (turn) fail(turn.reason)
        } catch { fail() }
    }
    void (async () => {
        peer.addTransceiver('audio', { direction: 'sendrecv' })
        await peer.setLocalDescription(await peer.createOffer())
        if (closed) return
        opening = true
        const answer = await openDictation(id, peer.localDescription!.sdp)
        if (closed) return
        if (!answer.success) {
            // Offer the account recovery action without displaying a provider diagnostic.
            const reconnect = /connect.*ChatGPT account|ChatGPT.*(?:authentication expired|login|sign in)|reconnect your account/i.test(answer.error || '')
            return fail(reconnect ? 'account' : 'failed')
        }
        await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
    })().catch(() => fail())
    return { pump, finish, cancel: () => fail('cancelled') }
}
