import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { AssistantVoiceTranscriptionState } from '@shared/assistant/contracts'
import { useSettings } from '@/lib/settings'
import { SettingsButton, SettingsRow, SettingsSection, SettingsSegmented, SettingsSwitch } from './settings-layout'

export function VoiceTranscriptionSettings() {
    const { settings, updateSettings } = useSettings()
    const chatGptEnabled = settings.assistantChatGptVoiceEnabled === true
    const live = typeof window !== 'undefined' && Boolean(window.devscope?.assistant?.openDictation && window.devscope?.assistant?.finishDictation)
    const checkAccount = chatGptEnabled && settings.assistantTranscriptionEnabled && settings.assistantTranscriptionEngine === 'codex'
    const [transcriptionState, setTranscriptionState] = useState<AssistantVoiceTranscriptionState | null>(null)
    const [transcriptionStateLoading, setTranscriptionStateLoading] = useState(false)
    const [transcriptionError, setTranscriptionError] = useState<string | null>(null)
    const requestRef = useRef(0)
    const loadTranscriptionState = useCallback(async () => {
        const request = ++requestRef.current
        setTranscriptionStateLoading(true)
        try {
            const result = await window.devscope.assistant.getVoiceTranscriptionState()
            if (request !== requestRef.current) return
            if (!result.success) throw new Error(result.error || 'Could not read ChatGPT transcription status.')
            setTranscriptionState(result.state)
            setTranscriptionError(null)
        } catch (error) {
            if (request === requestRef.current) setTranscriptionError(error instanceof Error ? error.message : 'Could not read ChatGPT transcription status.')
        } finally {
            if (request === requestRef.current) setTranscriptionStateLoading(false)
        }
    }, [])
    useEffect(() => {
        if (checkAccount) void loadTranscriptionState()
        else {
            setTranscriptionStateLoading(false)
            setTranscriptionState(null)
            setTranscriptionError(null)
        }
        return () => { requestRef.current += 1 }
    }, [loadTranscriptionState, checkAccount])

    const browserSpeechAvailable = typeof window !== 'undefined' && ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window)
    const chatGptVoiceStatus: { label: string; tone: 'ready' | 'warning' | 'muted'; title?: string } = transcriptionStateLoading
        ? { label: 'Checking', tone: 'muted' }
        : transcriptionError ? { label: 'Unavailable', tone: 'warning', title: transcriptionError }
            : transcriptionState?.status === 'ready' ? { label: 'Ready', tone: 'ready', title: transcriptionState.message || undefined }
                : transcriptionState?.status === 'signed-out' ? { label: 'Connect account', tone: 'warning', title: transcriptionState.message || undefined }
                    : transcriptionState?.status === 'unavailable' ? { label: 'Unavailable', tone: 'warning', title: transcriptionState.message || undefined }
                        : { label: 'Not checked', tone: 'muted' }
    return <SettingsSection title="Voice transcription">
        <SettingsRow title="Voice input" description="Dictate messages or record voice notes in chat." control={<SettingsSwitch checked={settings.assistantTranscriptionEnabled} onCheckedChange={(assistantTranscriptionEnabled) => updateSettings({ assistantTranscriptionEnabled })} label="Enable voice input" />} />
        {settings.assistantTranscriptionEnabled ? (<>
        {chatGptEnabled ? <SettingsRow title="Transcription engine" description="Choose how Zyra turns speech into text." control={<SettingsSegmented value={settings.assistantTranscriptionEngine} options={[{ value: 'browser', label: 'Browser' }, { value: 'codex', label: 'ChatGPT' }]} onChange={(assistantTranscriptionEngine) => updateSettings({ assistantTranscriptionEngine })} label="Transcription engine" />} /> : null}
        {settings.assistantTranscriptionEngine === 'codex' && !chatGptEnabled ? (
            <SettingsRow title="ChatGPT transcription" description="Enable ChatGPT voice above to use your saved engine, or switch to browser dictation."
                control={<SettingsButton onClick={() => void updateSettings({ assistantTranscriptionEngine: 'browser' })}>Use browser</SettingsButton>} />
        ) : settings.assistantTranscriptionEngine === 'codex' ? (<SettingsRow
            title="ChatGPT transcription"
            status={chatGptVoiceStatus.label}
            statusTone={chatGptVoiceStatus.tone}
            statusTitle={chatGptVoiceStatus.title}
            description={live
                ? 'Dictate for up to eight minutes. Stop and Send use the same live transcript.'
                : 'Record for up to eight minutes. Your connected ChatGPT account transcribes the recording when you stop.'}
            control={<SettingsButton variant="ghost" className="!size-7 !px-0" aria-label="Refresh ChatGPT transcription status" title="Refresh status" onClick={() => void loadTranscriptionState()} disabled={!settings.assistantTranscriptionEnabled || settings.assistantTranscriptionEngine !== 'codex' || transcriptionStateLoading}><RefreshCw size={12} className={transcriptionStateLoading ? 'animate-spin motion-reduce:animate-none' : ''} /></SettingsButton>}
        />) : (<SettingsRow
            title="Browser dictation"
            description="Your browser transcribes speech without Zyra sending audio to ChatGPT."
            status={browserSpeechAvailable ? 'Available' : 'Unavailable'}
            statusTone={browserSpeechAvailable ? 'ready' : 'warning'}
        />)}
        </>) : null}
    </SettingsSection>
}
