import { useLayoutEffect, useRef } from 'react'
import { AudioLines } from 'lucide-react'
import { InstructorVoiceOrb } from './InstructorVoiceOrb'
import type { InstructorVoicePreferences } from './instructor-voice-preferences'
import type { useAppVoiceSession } from './useAppVoiceSession'
import type { InstructorTranscriptEntry } from './instructor-voice-transcript'
import './AssistantCanonicalVoiceStage.css'

export function currentVoiceCaptions(entries: InstructorTranscriptEntry[]) {
    let reply = ''
    for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i]
        if (!entry.text.trim()) continue
        if (entry.role === 'user') return { prompt: entry.text, reply }
        if (entry.role === 'assistant' && !reply) reply = entry.text
    }
    return { prompt: '', reply }
}

function Caption({ text, speaker }: { text: string; speaker: string }) {
    const viewport = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const view = viewport.current!
        const copy = view.firstElementChild as HTMLElement
        const follow = () => {
            const distance = copy.offsetHeight - view.clientHeight
            const delta = distance - view.scrollTop
            view.scrollTop = Math.max(0, distance)
            view.classList.toggle('has-history', distance > 1)
            if (delta > 2 && delta < 60 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
                copy.animate([{ transform: 'translateY(' + Math.min(delta, 14) + 'px)' }, { transform: 'translateY(0)' }], { duration: 150, easing: 'ease-out' })
            }
        }
        follow()
        const observer = new ResizeObserver(follow)
        observer.observe(view)
        observer.observe(copy)
        return () => observer.disconnect()
    }, [])
    return <div ref={viewport} className="voice-caption" role="status" aria-label={speaker}>
        <div data-short={text.length < 92}>{text}</div>
    </div>
}

type StageVoice = Pick<ReturnType<typeof useAppVoiceSession>, 'transcript' | 'status' | 'microphoneMuted' | 'activityLevel'>
export function AssistantCanonicalVoiceStage({ voice, preferences, inset }: { voice: StageVoice; preferences: InstructorVoicePreferences; inset: number }) {
    const { prompt, reply } = currentVoiceCaptions(voice.transcript)
    const empty = voice.status === 'active' && !prompt && !reply
    return <div className="assistant-canonical-voice-stage" style={{ bottom: Math.max(140, inset) }}>
        <div className="voice-focus">
            <div className="voice-prompt-slot">
                {prompt && <div className="voice-prompt"><AudioLines size={15}/><Caption text={prompt} speaker="You"/></div>}
            </div>
            <div className="voice-strand">
                <InstructorVoiceOrb floating voice={preferences.voice} status={voice.status} activityLevel={voice.activityLevel}/>
            </div>
            <div className="voice-reply">
                <Caption text={reply || (empty ? voice.microphoneMuted ? 'Unmute or type to begin' : 'Listening…' : '')} speaker="Zyra"/>
            </div>
        </div>
    </div>
}
