import { useRef, type CSSProperties, type ReactNode } from 'react'
import { LoaderCircle, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react'
import { formatAudioTime } from './audio-player-time'
import { VideoSpeedControl } from './VideoSpeedControl'
import type { MediaPlayback } from './useMediaPlayback'

export default function MediaPlaybackControls({ player, label, kind, titleControl, sourceControl, showError = true }: {
    player: Omit<MediaPlayback, 'mediaRef' | 'events'>; label: string; kind: 'audio' | 'video'; titleControl?: ReactNode; sourceControl?: ReactNode; showError?: boolean
}) {
    const active = player.playing || player.waiting
    const hint = useRef<HTMLSpanElement>(null)
    return <>
        <button type="button" className="audio-player-toggle" {...{ [`data-${kind}-action`]: 'play' }} aria-label={`${active ? 'Pause' : 'Play'} ${label}`} onClick={() => { void player.togglePlayback() }}>
            {player.waiting || player.loading ? <LoaderCircle size={16} className="audio-player-spinner" aria-hidden="true" /> : player.playing ? <Pause size={15} fill="currentColor" aria-hidden="true" /> : <Play size={15} fill="currentColor" aria-hidden="true" />}
        </button>
        <span className="audio-player-track">
            <span className="audio-player-heading">
                {kind === 'audio' && <span className="audio-player-title" title={label}>{titleControl || label}</span>}
                <span className="audio-player-time" aria-live="off">{formatAudioTime(player.position)} <span>/ {player.duration ? formatAudioTime(player.duration) : '--:--'}</span></span>
            </span>
            <span className="media-seek-area">
            <span className="media-seek-hint" aria-hidden="true" ref={hint} />
            <input ref={player.seekRef} className="audio-player-seek" type="range" aria-label={`Seek ${label}`}
                onPointerMove={event => {
                    if (!hint.current || !player.duration) return
                    const rect = event.currentTarget.getBoundingClientRect()
                    const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
                    hint.current.textContent = formatAudioTime(player.duration * fraction)
                    hint.current.style.left = `clamp(24px, ${fraction * 100}%, 100% - 24px)`
                }}
                aria-valuetext={`${formatAudioTime(player.position)} of ${player.duration ? formatAudioTime(player.duration) : 'unknown duration'}`}
                min={0} max={player.duration || 1} step="any" defaultValue={0} disabled={!player.duration}
                style={{ '--audio-progress': '0%' } as CSSProperties} onChange={event => player.seek(event.currentTarget.valueAsNumber)} />
            </span>
        </span>
        {kind === 'video' ? <VideoSpeedControl rate={player.rate} changeRate={player.changeRate} /> :
            <button type="button" className="audio-player-tool audio-player-speed" data-audio-action="speed" title="Playback speed" aria-label={`Playback speed for ${label}: ${player.rate}x`} onClick={player.cycleRate}>{player.rate}x</button>}
        <span className={kind === 'video' ? 'video-volume' : 'contents'}>
        <button type="button" className="audio-player-tool" {...{ [`data-${kind}-action`]: 'mute' }} aria-label={`${player.muted ? 'Unmute' : 'Mute'} ${label}`} aria-pressed={player.muted} onClick={player.toggleMute}>
            {player.muted ? <VolumeX size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}
        </button>
        {kind === 'video' && <input type="range" aria-label="Volume" min={0} max={1} step={0.01}
            aria-valuetext={`${Math.round((player.muted ? 0 : player.volume) * 100)}%`} value={player.muted ? 0 : player.volume}
            onChange={event => player.changeVolume(event.currentTarget.valueAsNumber)} />}
        </span>
        {showError && player.error ? <span className="audio-player-error" role="alert">{player.error}
            <button type="button" aria-label={`Retry ${label}`} onClick={player.retry}><RotateCcw size={12} aria-hidden="true" />Retry</button>{sourceControl}
        </span> : null}
    </>
}
