export const CHATGPT_VOICE_DISABLED = 'Enable ChatGPT voice in Settings → Voice to use this feature.'

// One host permission covers native, browser and paired-device requests. A
// revoked session stays cancelled even if access is switched straight back on.
export class ChatGptVoiceAccess {
    private grant: AbortController | null = null

    get enabled() { return this.grant !== null }

    setEnabled(enabled: boolean) {
        if (enabled === true) {
            this.grant ??= new AbortController()
        } else {
            const previous = this.grant
            this.grant = null
            previous?.abort(new Error(CHATGPT_VOICE_DISABLED))
        }
    }

    requireSignal(request?: AbortSignal): AbortSignal {
        if (!this.grant) throw new Error(CHATGPT_VOICE_DISABLED)
        return request ? AbortSignal.any([this.grant.signal, request]) : this.grant.signal
    }
}

export const chatGptVoiceAccess = new ChatGptVoiceAccess()
