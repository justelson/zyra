export type LiveDictation = {
    pump(): void
    cancel(): void
}

/** The recording buffer is also the connection backlog. Never send a second RTP copy of the mic. */
export function startLiveDictation(chunks: Int16Array[], preview: (words: string) => void, unavailable: () => void): LiveDictation | null {
    const { openDictation, finishDictation } = window.devscope.assistant
    if (!openDictation || !finishDictation || typeof RTCPeerConnection === 'undefined') return null
    const id = crypto.randomUUID()
    const peer = new RTCPeerConnection()
    const events = peer.createDataChannel('oai-events')
    let ready = false, closed = false, opening = false
    let cursor = 0, text = ''
    const timeout = setTimeout(fail, 15_000)
    function close() {
        if (closed) return
        closed = true
        clearTimeout(timeout)
        peer.close()
        // Only the whole-note request owns voice history.
        if (opening) void finishDictation!(id).catch(() => undefined)
    }
    function fail() {
        if (closed) return
        close()
        unavailable()
    }
    function pump() {
        if (!ready || closed) return
        try {
            while (cursor < chunks.length) {
                if (events.bufferedAmount > 256 * 1024) return
                const chunk = chunks[cursor++]
                const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                events.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: btoa(String.fromCharCode(...bytes)) }))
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
                case 'session.created':
                case 'session.updated':
                    if (message.session?.type !== 'transcription' || message.session.audio?.input?.transcription?.model !== 'gpt-live-transcribe') {
                        // Signaling can apply the requested configuration after the initial event.
                        if (message.type === 'session.created' && !ready) break
                        return fail()
                    }
                    ready = true
                    clearTimeout(timeout)
                    pump()
                    break
                case 'conversation.item.input_audio_transcription.delta':
                    if (typeof message.delta !== 'string' || text.length + message.delta.length > 100_000) return fail()
                    text += message.delta
                    preview(text)
                    break
                case 'conversation.item.input_audio_transcription.completed':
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
    return { pump, cancel: close }
}
