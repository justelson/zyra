import type { AssistantTranscribeVoiceInput } from '@shared/assistant/contracts'

export type LiveDictation = {
    pump(): void
    finish(recording: AssistantTranscribeVoiceInput): Promise<string | null>
    cancel(): void
}

// Count energetic frames after the last preview, not quiet time before Stop.
function hasUnconfirmedAudio(chunks: Int16Array[], start: number) {
    let samples = 0
    for (let i = start; i < chunks.length; i++) {
        const chunk = chunks[i]
        let energy = 0
        for (const sample of chunk) energy += sample * sample
        if (energy > chunk.length * 300 ** 2) samples += chunk.length
        if (samples >= 24000 * 0.2) return true
    }
    return false
}

/** The recording buffer is also the connection backlog. Never send a second RTP copy of the mic. */
export function startLiveDictation(chunks: Int16Array[], preview: (words: string) => void, unavailable: () => void): LiveDictation | null {
    const { openDictation, finishDictation } = window.devscope.assistant
    if (!openDictation || !finishDictation || typeof RTCPeerConnection === 'undefined') return null
    const id = crypto.randomUUID()
    const peer = new RTCPeerConnection()
    const events = peer.createDataChannel('oai-events')
    let ready = false, closed = false, committed = false, opening = false
    let cursor = 0, text = '', lastDeltaCursor = 0
    let final: AssistantTranscribeVoiceInput | undefined
    let resolve!: (text: string | null) => void
    const result = new Promise<string | null>(done => { resolve = done })
    let timeout = setTimeout(fail, 15_000)
    function close(transcript?: string) {
        if (closed) return
        closed = true
        clearTimeout(timeout)
        peer.close()
        if (opening) void finishDictation!(id, final && transcript ? { recording: final, transcript } : undefined).catch(() => undefined)
        resolve(transcript ?? null)
    }
    function fail() {
        if (closed) return
        close()
        if (!final) unavailable()
    }
    function pump() {
        if (!ready || closed || committed) return
        try {
            while (cursor < chunks.length) {
                if (events.bufferedAmount > 256 * 1024) return
                const chunk = chunks[cursor++]
                const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                events.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: btoa(String.fromCharCode(...bytes)) }))
            }
            if (final) {
                committed = true
                events.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
            }
        } catch { fail() }
    }
    events.bufferedAmountLowThreshold = 64 * 1024
    events.onbufferedamountlow = pump
    events.onclose = events.onerror = fail
    peer.onconnectionstatechange = () => { if (peer.connectionState === 'failed') fail() }
    events.onmessage = event => {
        if (closed) return
        try {
            const message = JSON.parse(event.data)
            switch (message.type) {
                case 'session.updated':
                    if (message.session?.type !== 'transcription' || message.session.audio?.input?.transcription?.model !== 'gpt-live-transcribe') return fail()
                    ready = true
                    if (!final) clearTimeout(timeout)
                    pump()
                    break
                case 'conversation.item.input_audio_transcription.delta':
                    if (typeof message.delta !== 'string' || text.length + message.delta.length > 100_000) return fail()
                    text += message.delta
                    lastDeltaCursor = cursor
                    preview(text)
                    break
                case 'conversation.item.input_audio_transcription.completed': {
                    const words = typeof message.transcript === 'string' && message.transcript.trim()
                    if (!committed || !words || words.length > 100_000) return fail()
                    // A completion can lag behind the deltas, or echo the preview
                    // even though more speech was queued. Recover from the full PCM.
                    const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '')
                    const liveWords = normalize(text)
                    const finalWords = normalize(words)
                    if (liveWords.length > finalWords.length && liveWords.startsWith(finalWords)) return fail()
                    if (liveWords && liveWords === finalWords && hasUnconfirmedAudio(chunks, lastDeltaCursor)) return fail()
                    close(words)
                    break
                }
                case 'error':
                case 'conversation.item.input_audio_transcription.failed': fail()
            }
        } catch { fail() }
    }
    void (async () => {
        peer.addTransceiver('audio', { direction: 'sendrecv' })
        await peer.setLocalDescription(await peer.createOffer())
        if (closed) return
        opening = true
        const answer = await openDictation(id, peer.localDescription!.sdp)
        if (closed) return
        if (!answer.success) return fail()
        await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
    })().catch(fail)
    return {
        pump, cancel: () => close(),
        finish(recording) {
            if (!closed && !final) {
                final = recording
                clearTimeout(timeout)
                timeout = setTimeout(fail, 9000)
                pump()
            }
            return result
        }
    }
}
