import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { MemoryRouter } from 'react-router-dom'
import { checkVoiceRecorderInput } from './voice-recorder-input'
import { AssistantComposerView } from '../../src/renderer/src/pages/assistant/AssistantComposerView'
import { useAssistantComposerController } from '../../src/renderer/src/pages/assistant/useAssistantComposerController'
import { AssistantNewChatGreeting } from '../../src/renderer/src/pages/assistant/AssistantNewChatGreeting'

const container = document.getElementById('root')!
type Stage = 'idle' | 'empty' | 'live' | 'processing'
function Composer({ stage, width }: { stage: Stage; width: number }) {
    const controller = useAssistantComposerController({
        sessionId: 'geometry', useSettingsDefaults: true, placement: 'center',
        isConnected: true, isThinking: true, isSending: false, disabled: false,
        activeModel: 'openai/example', activeEffort: 'high', runtimeMode: 'approval-required',
        onStop: () => {}, onSend: async () => true, onSelectProject: () => {}, onCreateProject: () => {}
    })
    return <section style={{ width, maxWidth: '100%', margin: '60px auto' }}>
        <AssistantNewChatGreeting prompt="What are we working on?" />
        <AssistantComposerView controller={{ ...controller,
            text: stage === 'live' || stage === 'processing' ? 'Keep the project on the right edge while I dictate this message.' : '',
            voiceInput: { ...controller.voiceInput, isRecording: stage === 'empty' || stage === 'live', isTranscribing: stage === 'processing',
                waveformLevels: Array.from({ length: 180 }, (_, i) => .2 + .7 * Math.abs(Math.cos(i * 1.7))) }
        }} />
    </section>
}

async function checkLayout() {
    const results = await checkVoiceRecorderInput(createRoot(container))
    const root = createRoot(container)
    const bounds = (selector: string) => {
        const node = document.querySelector(selector)
        if (!node) throw Error(`Missing composer element ${selector}`)
        return node.getBoundingClientRect()
    }
    for (const width of [340, 672]) {
        for (const stage of ['idle', 'live', 'processing', 'empty'] as const) {
            flushSync(() => root.render(<MemoryRouter><Composer stage={stage} width={width} /></MemoryRouter>))
            await new Promise(resolve => setTimeout(resolve, 550))
            const frame = bounds('[data-assistant-composer-frame]')
            const chip = bounds('[data-assistant-new-chat-project-chip]')
            if (Math.abs(frame.right - chip.right - 12) > 1 || Math.abs(chip.bottom - frame.top - 8) > 1) throw Error(`Project chip left the right seam: ${width} ${stage}`)
            if (stage === 'idle') continue
            if (stage === 'processing') {
                const spinner = document.querySelector('button[aria-label="Transcribing"]:disabled')
                const send = document.querySelector('button[aria-label="Transcribe and send voice note"]:disabled')
                if (!spinner?.querySelector('svg.animate-spin') || !send || getComputedStyle(spinner.parentElement!).opacity !== '1') throw Error('Missing visible processing controls')
                const opacity = Number(getComputedStyle(send).opacity)
                if (opacity <= 0 || opacity >= 1) throw Error(`Send should be dimmed, got opacity ${opacity}`)
                if (getComputedStyle(document.querySelector('.assistant-waveform-shimmer')!).animationDuration !== '2.8s' && !matchMedia('(prefers-reduced-motion: reduce)').matches) throw Error('Expected a slow shimmer')
            }
            if (stage === 'empty' && frame.height > 57) throw Error(`Excess recorder padding: ${frame.height}`)
            if (document.querySelector('[aria-label="Stop current turn"]')) throw Error('Thread stop appeared during dictation')
            for (const label of [stage === 'processing' ? 'Transcribing' : 'Stop dictation and keep text', 'Transcribe and send voice note']) {
                const action = bounds(`[aria-label="${label}"]`)
                if (action.top < chip.bottom + 3 || Math.abs(action.width - 34) > .1 || Math.abs(action.height - 34) > .1 || frame.right - action.right < 12) throw Error(`Overlapping or mis-sized action: ${width} ${stage} ${label}: ${JSON.stringify({frame, chip, action})}`)
                if (stage === 'empty' && Math.abs((action.top - frame.top) - (frame.bottom - action.bottom)) > 1) throw Error('Recorder is not centered')
            }
        }
    }
    // Leave the two processing layouts available for the offscreen QA capture.
    flushSync(() => root.render(<MemoryRouter><Composer stage="processing" width={340} /><Composer stage="processing" width={672} /></MemoryRouter>))
    await new Promise(resolve => setTimeout(resolve, 550))
    return [...results, 'Project pill, Stop spinner, dimmed Send and frozen waveform fit at 340 and 672px']
}
;(window as any).sidebarContinuityCheck = checkLayout()
