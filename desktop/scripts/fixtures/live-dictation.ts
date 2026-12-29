import type { AssistantDictationFinal, AssistantSaveVoiceHistoryInput } from '../../src/shared/assistant/contracts'

/** Replay provider events on the current data channel with no device or account. */
export function installLiveDictationFixture() {
    const assistant = (window as any).devscope.assistant
    const originalPeer = window.RTCPeerConnection
    const original = { openDictation: assistant.openDictation, finishDictation: assistant.finishDictation, saveVoiceHistory: assistant.saveVoiceHistory }
    const notes: AssistantDictationFinal[] = []
    const recovery: AssistantSaveVoiceHistoryInput[] = []
    const state = { commits: 0, peersClosed: 0, opened: '', closed: '' }
    let channel: { onmessage: ((e: {data: string}) => void) | null; bufferedAmount: number; send(data: string): void }
    ;(window as any).RTCPeerConnection = class {
        localDescription = { sdp: 'synthetic' }
        createDataChannel() {
            state.commits = 0
            state.closed = ''
            channel = { onmessage: null, bufferedAmount: 0, send(data) {
                if (JSON.parse(data).type === 'input_audio_buffer.commit') state.commits++
            } }
            return channel
        }
        addTransceiver() {}
        createOffer() { return {} }
        setLocalDescription() {}
        setRemoteDescription() {}
        close() { state.peersClosed++ }
    }
    assistant.openDictation = async (id: string) => { state.opened = id; return { success: true, sdp: 'synthetic' } }
    assistant.finishDictation = async (id: string, note?: AssistantDictationFinal) => {
        state.closed = id
        if (note) notes.push(note)
        return { success: true }
    }
    assistant.saveVoiceHistory = async (item: AssistantSaveVoiceHistoryInput) => { recovery.push(item); return { success: true } }
    const deliver = (type: string, fields: object = {}) => channel.onmessage?.({ data: JSON.stringify({ type, ...fields }) })
    return {
        state, notes, recovery, deliver,
        preview(delta: string) {
            deliver('session.updated', { session: { type: 'transcription', audio: { input: { transcription: { model: 'gpt-live-transcribe' } } } } })
            deliver('conversation.item.input_audio_transcription.delta', { item_id: 'voice', delta })
        },
        acknowledge: () => deliver('input_audio_buffer.committed', { item_id: 'voice' }),
        finish: (transcript: string) => deliver('conversation.item.input_audio_transcription.completed', { item_id: 'voice', transcript }),
        restore() {
            window.RTCPeerConnection = originalPeer
            Object.assign(assistant, original)
        }
    }
}
