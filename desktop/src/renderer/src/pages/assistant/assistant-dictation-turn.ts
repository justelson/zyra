export type DictationTurnResult =
    | { success: true; text: string }
    | { success: false; reason: 'failed' | 'empty' }

const failed = { success: false, reason: 'failed' } as const
const maxTranscriptLength = 100_000

// One fresh, manually committed turn per recording. A completion can precede
// its acknowledgement. Never concatenate the preview onto the full result.
export function createDictationTurn(preview: (text: string) => void) {
    let text = ''
    let committedId: string | undefined
    const pending = new Map<string, DictationTurnResult>()
    return (message: Record<string, unknown>, committing: boolean): DictationTurnResult | undefined => {
        const id = message.item_id
        switch (message.type) {
            case 'conversation.item.input_audio_transcription.delta': {
                if (committing) return
                const delta = message.delta
                if (typeof delta !== 'string' || text.length + delta.length > maxTranscriptLength) return failed
                text += delta
                preview(text)
                return
            }
            case 'input_audio_buffer.committed':
                if (!committing || typeof id !== 'string' || !id || (committedId && id !== committedId)) return failed
                committedId = id
                return pending.get(id)
            case 'conversation.item.input_audio_transcription.completed':
            case 'conversation.item.input_audio_transcription.failed': {
                if (!committing || typeof id !== 'string' || !id) return failed
                if (committedId && committedId !== id) return
                const transcript = message.transcript
                const result: DictationTurnResult =
                    message.type.endsWith('.failed') || typeof transcript !== 'string' || transcript.length > maxTranscriptLength
                        ? failed
                        : transcript.trim() ? { success: true, text: transcript.trim() } : { success: false, reason: 'empty' }
                if (committedId === id) return result
                if (!pending.has(id)) {
                    if (pending.size >= 4) return failed
                    pending.set(id, result)
                }
                return
            }
            case 'error': return failed
        }
    }
}
