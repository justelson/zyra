import { useEffect, useRef, useState, type CSSProperties } from 'react'

const presets = [0.5, 0.75, 1, 1.25, 1.5, 2]
const minRate = 0.25
const maxRate = 3

export function VideoSpeedControl({ rate, changeRate }: { rate: number; changeRate: (rate: number) => void }) {
    const root = useRef<HTMLSpanElement>(null)
    const trigger = useRef<HTMLButtonElement>(null)
    const [open, setOpen] = useState(false)
    useEffect(() => {
        const doc = root.current?.ownerDocument
        if (!doc || !open) return
        const dismiss = (event: Event) => {
            if (root.current && !event.composedPath().includes(root.current)) setOpen(false)
        }
        doc.addEventListener('pointerdown', dismiss, true)
        doc.addEventListener('focusin', dismiss, true)
        return () => {
            doc.removeEventListener('pointerdown', dismiss, true)
            doc.removeEventListener('focusin', dismiss, true)
        }
    }, [open])
    const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }) }
    return <span className="video-speed" ref={root} onKeyDown={event => {
        if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    }}>
        <button type="button" ref={trigger} className="audio-player-speed" data-video-action="speed" title="Playback speed"
            aria-label={`Playback speed: ${rate}x`} aria-expanded={open} onClick={() => setOpen(!open)}>{rate}×</button>
        {open && <span className="video-speed-panel" role="group" aria-label="Playback speed">
            <span className="video-speed-heading">Playback speed<span>{rate}×</span></span>
            <span className="video-speed-presets">{presets.map(value =>
                <button type="button" key={value} data-rate={value} aria-pressed={rate === value}
                    onClick={() => { changeRate(value); close() }}>{value}×</button>
            )}</span>
            <input className="audio-player-seek" type="range" aria-label="Custom playback speed" min={minRate} max={maxRate} step={0.05} value={rate}
                style={{ '--audio-progress': `${100 * (rate - minRate) / (maxRate - minRate)}%` } as CSSProperties}
                aria-valuetext={`${rate} times`} onChange={event => changeRate(event.currentTarget.valueAsNumber)} />
        </span>}
    </span>
}
