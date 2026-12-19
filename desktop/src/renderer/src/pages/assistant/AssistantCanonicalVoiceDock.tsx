import { createContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, Mic, MicOff, PhoneOff, RotateCw, VolumeX } from 'lucide-react'
import { FileTextSpark } from '@/components/ui/FileSparkIcons'
import { useSettings } from '@/lib/settings'
import { getNativeVoiceWidgetClient } from '@/lib/native-voice-widget'
import { ComposerAttachmentsShelf } from './AssistantComposerSections'
import { buildPromptImageInputs, buildPromptWithContextFiles } from './assistant-composer-utils'
import { ComposerTextInput } from './ComposerTextInput'
import type { useAppVoiceSession } from './useAppVoiceSession'
import type { AssistantComposerController } from './useAssistantComposerController'
import './AssistantCanonicalVoiceDock.css'

type VoiceDock = Pick<ReturnType<typeof useAppVoiceSession>, 'callId' | 'status' | 'microphoneMuted' | 'speakerMuted' | 'toggleSpeaker' | 'error' | 'sendMessage' | 'toggleMicrophone' | 'stop'> & {
    retry: () => void
}
export const VoiceDockContext = createContext<VoiceDock | null>(null)

export function AssistantCanonicalVoiceDock({ controller, voice, controls, fileInput, preview }: {
    controller: AssistantComposerController
    voice: VoiceDock
    controls: ReactNode
    fileInput: ReactNode
    preview: ReactNode
}) {
    const { settings } = useSettings()
    const api = getNativeVoiceWidgetClient(window.devscope.voiceWidget)
    const inlineCall = voice.callId
    useEffect(() => {
        if (!api || !inlineCall) return
        const present = (inline: boolean) => {
            void api.command({ callId: inlineCall, action: inline ? 'inline' : 'floating' }).catch(() => undefined)
        }
        const sync = () => present(!document.hidden && document.hasFocus())
        sync()
        window.addEventListener('focus', sync)
        window.addEventListener('blur', sync)
        document.addEventListener('visibilitychange', sync)
        return () => {
            window.removeEventListener('focus', sync)
            window.removeEventListener('blur', sync)
            document.removeEventListener('visibilitychange', sync)
            present(false)
        }
    }, [api, inlineCall])
    const [sending, setSending] = useState(false)
    const [message, setMessage] = useState('')
    const mounted = useRef(false)
    const pending = useRef(false)
    useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
    const stopping = voice.status === 'stopping'
    const active = voice.status === 'active'
    const failed = voice.status === 'error'
    const files = controller.contextFiles
    useEffect(() => { setMessage('') }, [files, controller.text, controller.removingAttachmentIds])
    const hasDraft = Boolean(controller.text.trim() || files.length)
    const unavailable = Boolean(controller.inlineMentionTags.length || (!api && files.length))
    const canSend = active && hasDraft && !unavailable && !sending
    const canAttach = api && !sending && !stopping && !controller.capabilities.attachDisabled
    const notice = voice.error || message || (unavailable ? 'End voice to send these references in Chat.'
        : voice.status === 'requesting-microphone' ? 'Allow microphone access to continue.'
        : voice.status === 'connecting' ? 'Connecting to voice…'
        : stopping ? 'Ending voice…' : '')
    async function send() {
        if (!canSend || pending.current) return
        if (controller.hasPendingAttachments() || controller.removingAttachmentIds.length) {
            setMessage('Wait for the attachment changes to finish, then send again.')
            return
        }
        pending.current = true
        setSending(true)
        setMessage('')
        const draft = controller.text
        try {
            const text = draft.trim() || 'Please use the attached context files.'
            const result = await voice.sendMessage({
                text,
                ...(files.length ? { attachments: {
                    contextText: buildPromptWithContextFiles(text, files),
                    images: buildPromptImageInputs(files)
                } } : {})
            })
            if (!mounted.current) return
            if (result.success) {
                if (files.length) controller.clearSentAttachments(files)
                controller.setText(current => current === draft ? '' : current)
                requestAnimationFrame(() => { if (mounted.current) controller.textareaRef.current?.focus() })
            } else setMessage(result.error || 'Voice could not send your message.')
        } catch {
            if (mounted.current) setMessage('Voice could not send your message. Try again.')
        } finally {
            pending.current = false
            if (mounted.current) setSending(false)
        }
    }
    return <div className="assistant-canonical-voice-dock pointer-events-auto">
        {notice && <p role="status" className="mb-2 text-center text-xs text-sparkle-text-secondary">{notice}</p>}
        {api && fileInput}
        {preview}
        <ComposerAttachmentsShelf
            contextFiles={files}
            compact={controller.compact}
            removingAttachmentIds={controller.removingAttachmentIds}
            onPreview={controller.setPreviewAttachment}
            onRemove={controller.removeAttachment}
            onUpdate={controller.updateAttachment}
        />
        <div className="voice-editor" ref={controller.composerRootRef} data-assistant-composer-frame="true" data-zyra-part="chat.composer">
            <div className="px-3 pb-1.5 pt-2.5 sm:px-3.5 sm:pt-3" onClick={() => controller.textareaRef.current?.focus()}>
                <ComposerTextInput
                    ref={controller.textareaRef}
                    rows={2}
                    value={controller.text}
                    placeholder="Message Zyra..."
                    aria-label="Message Zyra"
                    theme={settings.appearanceResolvedMode}
                    disabled={sending || stopping || unavailable}
                    tags={controller.inlineMentionTags}
                    onTagsChange={controller.setInlineMentionTags}
                    onRemoveTag={() => setMessage('End voice to edit attached references.')}
                    onPaste={canAttach ? controller.handlePaste : undefined}
                    onChange={event => controller.setText(event.target.value)}
                    onKeyDown={event => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                            event.preventDefault()
                            if (!event.repeat) void send()
                        }
                    }}
                    className="max-h-[120px] w-full overflow-y-auto pl-[3px] pr-2 text-[14.5px] font-normal leading-[1.4rem] text-sparkle-text outline-none"
                />
            </div>
            <div className="voice-controls flex items-center justify-between gap-2 px-2 pb-2 [container-type:inline-size]">
                {api && <button type="button" disabled={!canAttach}
                    onClick={() => controller.filePickerRef.current?.click()}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-sparkle-text-muted transition-colors hover:bg-sparkle-card-hover hover:text-sparkle-text disabled:opacity-50"
                    aria-label="Attach files" title={canAttach ? 'Attach files' : controller.capabilities.detailLabel || 'Attachments unavailable'}>
                    <FileTextSpark size={17} />
                </button>}
                {controls}
                <div className="assistant-composer-footer-actions flex shrink-0 items-center gap-2">
                    {voice.speakerMuted && <button className="voice-action" type="button" aria-label="Unmute speaker"
                        title="Unmute speaker" onClick={voice.toggleSpeaker}><VolumeX size={17}/></button>}
                    {failed ? <button className="voice-action" type="button" title="Retry voice" aria-label="Retry voice" onClick={() => voice.retry()}><RotateCw size={16}/></button>
                    : <button className="voice-action" type="button" disabled={stopping} onClick={voice.toggleMicrophone}
                        aria-pressed={!voice.microphoneMuted} title={voice.microphoneMuted ? 'Unmute microphone' : 'Mute microphone'}
                        aria-label={voice.microphoneMuted ? 'Unmute microphone' : 'Mute microphone'}>
                        {voice.microphoneMuted ? <MicOff size={17}/> : <Mic size={17}/>}
                    </button>}
                    <button type="button" className="voice-action end-voice" disabled={stopping} aria-label="End voice" title="End voice"
                        onClick={() => { void voice.stop().then(ok => { if (!ok && mounted.current) setMessage('Could not end voice. Try again.') }).catch(() => setMessage('Could not end voice. Try again.')) }}>
                        <PhoneOff size={17}/>
                    </button>
                    {hasDraft && <button type="button" className="voice-action send-voice" disabled={!canSend} title="Send message" aria-label="Send message" onClick={() => void send()}><ArrowUp size={19}/></button>}
                </div>
            </div>
        </div>
    </div>
}
