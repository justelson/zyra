import { createAssistantVoicePcmPayload } from './assistant-voice-recorder'
import type { AssistantDictationJob } from './assistant-dictation-jobs'
import type { LiveDictationResult } from './assistant-live-dictation'

/** A native live recording never switches transcription engines, even on failure. */
export async function completeLiveDictation(
    result: LiveDictationResult, chunks: Int16Array[], job: AssistantDictationJob,
    submit?: (transcript: string) => Promise<void>
) {
    if (job.cancelled) return
    if (result.success) {
        job.transcript(result.text)
        if (submit) await submit(result.text)
        return
    }
    if (result.reason === 'cancelled') return
    if (result.reason === 'history') {
        job.transcript(result.text)
        throw new Error('Could not save the transcript. Review the draft before sending.')
    }

    // No confirmed final text. Keep the editable preview. Only this failure
    // path encodes a WAV for local recovery.
    const recording = createAssistantVoicePcmPayload(chunks)
    if (!recording) throw new Error('No audio was captured. Try recording again.')
    const saved = await window.devscope.assistant.saveVoiceHistory({ engine: 'codex', failed: true, recording })
    if (!saved.success) throw new Error(saved.error || 'Live transcription failed and the recording could not be saved.')
    const reason = result.reason === 'empty' ? 'No speech was recognized.'
        : result.reason === 'timeout' ? 'Live transcription timed out.'
            : result.reason === 'account' ? 'Reconnect your ChatGPT account.' : 'Live transcription was interrupted.'
    throw new Error(`${reason} No message was sent. Find the audio in Settings → Voice → History.`)
}
