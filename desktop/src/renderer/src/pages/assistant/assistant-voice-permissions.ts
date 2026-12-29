import type { Settings } from '@/lib/settings'

type VoicePreferences = Pick<Settings, 'assistantChatGptVoiceEnabled' | 'assistantTranscriptionEnabled' | 'assistantTranscriptionEngine'>

export function canDictate(settings: VoicePreferences): boolean {
    return settings.assistantTranscriptionEnabled === true && (settings.assistantTranscriptionEngine === 'browser'
        || (settings.assistantTranscriptionEngine === 'codex' && settings.assistantChatGptVoiceEnabled === true))
}
