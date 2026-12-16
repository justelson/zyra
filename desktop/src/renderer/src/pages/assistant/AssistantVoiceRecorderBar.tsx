import { memo, useEffect, useRef, useState, type RefObject } from 'react'
import { ArrowUp, Square, X } from 'lucide-react'
import { cn } from '@/lib/utils'

const BAR_WIDTH_PX = 2
const BAR_GAP_PX = 2
const BAR_MIN_HEIGHT_PX = 2
const BAR_MAX_HEIGHT_PX = 22

function VoiceWaveform({ levels, className }: {
    levels: readonly number[]
    className?: string
}) {
    return (
        <div
            className={cn('flex h-full min-w-0 items-center', className)}
            style={{ gap: `${BAR_GAP_PX}px` }}
            aria-hidden="true"
        >
            {levels.map((level, index) => {
                const clamped = Math.max(0, Math.min(1, level))
                const height = Math.round(BAR_MIN_HEIGHT_PX + clamped * (BAR_MAX_HEIGHT_PX - BAR_MIN_HEIGHT_PX))
                return (
                    <span
                        key={index}
                        className={cn('shrink-0 rounded-full', height === BAR_MIN_HEIGHT_PX ? 'bg-current opacity-35' : 'bg-[var(--color-text-secondary)] opacity-80')}
                        style={{
                            width: `${BAR_WIDTH_PX}px`,
                            height: `${height}px`
                        }}
                    />
                )
            })}
        </div>
    )
}

export const AssistantVoiceRecorderBar = memo(function AssistantVoiceRecorderBar({
    disabled,
    durationLabel,
    isTranscribing,
    waveformLevels,
    transcriptVisible,
    externalCancel,
    onToggleTranscript,
    onCancel,
    onSubmit,
    onSend,
    inputRef
}: {
    disabled?: boolean
    durationLabel: string
    isTranscribing: boolean
    waveformLevels: readonly number[]
    transcriptVisible?: boolean
    externalCancel?: boolean
    onToggleTranscript?: () => void
    onCancel: () => void
    onSubmit: () => void
    onSend: () => void
    inputRef?: RefObject<HTMLDivElement | null>
}) {
    const localInputRef = useRef<HTMLDivElement | null>(null)
    const recorderInputRef = inputRef || localInputRef
    const trackRef = useRef<HTMLDivElement | null>(null)
    const [visibleBarCount, setVisibleBarCount] = useState(96)

    useEffect(() => {
        if (!disabled && !isTranscribing) recorderInputRef.current?.focus({ preventScroll: true })
    }, [disabled, isTranscribing, recorderInputRef])

    useEffect(() => {
        const node = trackRef.current
        if (!node) return
        const measure = () => {
            if (node.clientWidth > 0) {
                setVisibleBarCount(Math.max(8, Math.floor(node.clientWidth / (BAR_WIDTH_PX + BAR_GAP_PX))))
            }
        }
        measure()
        if (typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(measure)
        observer.observe(node)
        return () => observer.disconnect()
    }, [])

    const visibleLevels = waveformLevels.slice(-visibleBarCount)
    const waveformSamples = [
        ...Array<number>(Math.max(0, visibleBarCount - visibleLevels.length)).fill(0),
        ...visibleLevels
    ]

    return (
        <div
            ref={recorderInputRef}
            className="flex h-[34px] min-w-0 flex-1 items-center gap-2 text-sparkle-text"
            role="group"
            tabIndex={disabled || isTranscribing ? -1 : 0}
            style={{ outline: 'none' }}
            onPointerDown={event => { if (!(event.target as HTMLElement).closest('button')) recorderInputRef.current?.focus({ preventScroll: true }) }}
            onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Escape' && !event.repeat) {
                    event.preventDefault()
                    event.stopPropagation()
                    onCancel()
                    return
                }
                if (event.key !== 'Enter' || event.target !== event.currentTarget) return
                event.preventDefault()
                if (!disabled && !isTranscribing && !event.repeat) {
                    if (event.shiftKey) onSubmit()
                    else onSend()
                }
            }}
            aria-label={isTranscribing ? 'Voice note transcription' : 'Voice note recorder'}
            aria-description={isTranscribing ? undefined : durationLabel}
            data-state={isTranscribing ? 'transcribing' : 'recording'}
        >
            {!externalCancel && <button
                type="button"
                onClick={onCancel}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sparkle-text-muted transition-[background-color,color,transform] duration-200 hover:scale-[1.04] hover:bg-white/[0.07] hover:text-sparkle-text active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transform-none motion-reduce:transition-none"
                title={isTranscribing ? 'Cancel transcription' : 'Cancel voice note'}
                aria-label={isTranscribing ? 'Cancel transcription' : 'Cancel voice note'}
            >
                <X size={18} />
            </button>}

            {/* Stopping capture leaves the last samples intact until the job settles. */}
            <div ref={trackRef} className={cn('flex h-6 min-w-0 flex-1 items-center overflow-hidden', isTranscribing && 'assistant-waveform-shimmer motion-reduce:animate-none')}>
                {onToggleTranscript ? (
                    <button type="button" onClick={onToggleTranscript} disabled={isTranscribing}
                        className="flex h-full w-full items-center rounded-md transition-colors enabled:hover:bg-white/[0.06] focus-visible:outline-offset-[-2px]"
                        aria-expanded={transcriptVisible}
                        title={transcriptVisible ? 'Hide live transcript' : 'Show live transcript'}
                        aria-label={transcriptVisible ? 'Hide live transcript' : 'Show live transcript'}>
                        <VoiceWaveform levels={waveformSamples} className="ml-auto" />
                    </button>
                ) : <VoiceWaveform levels={waveformSamples} className="ml-auto" />}
            </div>
            <span className="sr-only" role="status">{isTranscribing ? 'Transcribing…' : ''}</span>

            <div className={cn(
                'flex shrink-0 items-center gap-1 transition-[opacity,transform] duration-200 ease-out motion-reduce:transform-none motion-reduce:transition-none',
                isTranscribing && 'pointer-events-none scale-90 opacity-0'
            )}>
                <button
                    type="button"
                    onClick={onSubmit}
                    disabled={disabled || isTranscribing}
                    tabIndex={isTranscribing ? -1 : 0}
                    aria-hidden={isTranscribing}
                    className="inline-flex size-[34px] shrink-0 items-center justify-center rounded-full border border-[var(--settings-border-strong)] bg-[var(--settings-control)] text-sparkle-text-secondary transition-colors hover:bg-sparkle-card-hover hover:text-sparkle-text disabled:opacity-45"
                    title="Stop dictation and keep text (Shift+Enter)"
                    aria-label="Stop dictation and keep text"
                >
                    <Square size={14} fill="currentColor" />
                </button>
                <button
                    type="button"
                    onClick={onSend}
                    disabled={disabled || isTranscribing}
                    tabIndex={isTranscribing ? -1 : 0}
                    aria-hidden={isTranscribing}
                    className="inline-flex size-[34px] shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[var(--accent-contrast)] transition-colors hover:bg-[color-mix(in_srgb,var(--accent-primary)_88%,var(--color-text))] disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:transition-none"
                    title="Transcribe and send voice note (Shift+Enter to keep as draft)"
                    aria-label="Transcribe and send voice note"
                >
                    <ArrowUp size={18} strokeWidth={2.25} />
                </button>
            </div>
        </div>
    )
})
